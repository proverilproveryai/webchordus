#import <Foundation/Foundation.h>
#include <CommonCrypto/CommonDigest.h>
#include <Security/Security.h>

#include "bridge.hpp"
#include "lan-name.hpp"
#include "civetweb.h"

#include <arpa/inet.h>
#include <chrono>
#include <cstring>
#include <ifaddrs.h>
#include <mutex>
#include <net/if.h>
#ifdef WEBCHORDUS_ARP_TRACE
#include <os/log.h>
#endif
#include <thread>
#include <unordered_map>

namespace webchordus {
namespace {
double now()
{
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

std::string hex(const unsigned char* bytes, std::size_t length)
{
    static constexpr char digits[] = "0123456789abcdef";
    std::string result;
    result.reserve(length * 2);
    for (std::size_t i = 0; i < length; ++i) {
        result.push_back(digits[bytes[i] >> 4]);
        result.push_back(digits[bytes[i] & 15]);
    }
    return result;
}

std::string secret()
{
    std::array<unsigned char, 32> bytes{};
    if (SecRandomCopyBytes(kSecRandomDefault, bytes.size(), bytes.data()) != errSecSuccess) return {};
    return hex(bytes.data(), bytes.size());
}

std::string digest(const std::string& value)
{
    std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> bytes{};
    CC_SHA256(value.data(), static_cast<CC_LONG>(value.size()), bytes.data());
    return hex(bytes.data(), bytes.size());
}

struct LanAddress {
    std::string ip;
    unsigned interfaceIndex = 0;
};

LanAddress lanAddress()
{
    ifaddrs* interfaces = nullptr;
    if (getifaddrs(&interfaces) != 0) return {};
    LanAddress address;
    for (auto* entry = interfaces; entry; entry = entry->ifa_next) {
        if (!entry->ifa_addr || entry->ifa_addr->sa_family != AF_INET ||
            !(entry->ifa_flags & IFF_UP) || (entry->ifa_flags & IFF_LOOPBACK) ||
            std::strncmp(entry->ifa_name, "en", 2) != 0) continue;
        const auto ip = reinterpret_cast<const sockaddr_in*>(entry->ifa_addr)->sin_addr;
        const auto numeric = ntohl(ip.s_addr);
        if ((numeric >> 24) != 10 && (numeric >> 20) != 0xac1 && (numeric >> 16) != 0xc0a8) continue;
        char buffer[INET_ADDRSTRLEN]{};
        if (inet_ntop(AF_INET, &ip, buffer, sizeof(buffer))) {
            address = {buffer, if_nametoindex(entry->ifa_name)};
            break;
        }
    }
    freeifaddrs(interfaces);
    return address;
}

NSString* string(const std::string& value)
{
    return [NSString stringWithUTF8String:value.c_str()];
}

std::string valueOf(id value)
{
    if (![value isKindOfClass:[NSString class]]) return {};
    const char* text = [value UTF8String];
    return text ? text : "";
}

bool numeric(id value, double minimum, double maximum, double& valueOut)
{
    if (![value isKindOfClass:[NSNumber class]] ||
        CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) return false;
    valueOut = [value doubleValue];
    return std::isfinite(valueOut) && valueOut >= minimum && valueOut <= maximum;
}

bool integer(id value, int minimum, int maximum, int& valueOut)
{
    double number;
    if (!numeric(value, minimum, maximum, number) || number != std::trunc(number)) return false;
    valueOut = static_cast<int>(number);
    return true;
}

void send(mg_connection* connection, NSDictionary* message)
{
    NSData* data = [NSJSONSerialization dataWithJSONObject:message options:0 error:nil];
    if (data) mg_websocket_write(connection, MG_WEBSOCKET_OPCODE_TEXT,
                                 static_cast<const char*>(data.bytes), data.length);
}
}

struct Bridge::Impl {
    enum class Role { guest, editor, tablet };
    struct Client {
        Role role = Role::guest;
        double seen = now();
        int retriggerEdit = 0;
    };

    explicit Impl(Performance& engine, Hardware& output) : performance(engine), hardware(output), editorKey(secret()) {}

    ~Impl()
    {
        stopping.store(true);
        if (worker.joinable()) worker.join();
        if (local) mg_stop(local);
        performance.flush();
    }

    Performance& performance;
    Hardware& hardware;
    const std::string editorKey;
    std::filesystem::path assets;
    mutable std::mutex mutex;
    Settings config;
    mg_context* local = nullptr;
    int localPort = 0;
    std::unordered_map<mg_connection*, Client> clients;
    mg_connection* active = nullptr;
    mg_connection* pending = nullptr;
    double pendingUntil = 0;
    std::string lanUrl;
    bool lanNameReady = false;
    const char* lanNameStatus = "offline";
    std::uint32_t lanRequest = 0;
    std::atomic<bool> stopping{false};
    std::thread worker;
    Transport transport;
    RetriggerSettings retrigger;

    static int http(mg_connection* connection, void* data)
    {
        auto& self = *static_cast<Impl*>(data);
        const auto* request = mg_get_request_info(connection);
        const std::string uri = request->local_uri ? request->local_uri : "";
        if ((std::strcmp(request->request_method, "GET") && std::strcmp(request->request_method, "HEAD")) ||
            uri.empty() || uri.size() > 200 || uri.find("..") != std::string::npos ||
            uri.find_first_not_of("/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-") != std::string::npos) {
            mg_send_http_error(connection, 404, "%s", "Not found");
            return 404;
        }
        const auto path = self.assets / (uri == "/" ? "index.html" : uri.substr(1));
        std::error_code error;
        if (!std::filesystem::is_regular_file(path, error)) {
            mg_send_http_error(connection, 404, "%s", "Not found");
            return 404;
        }
        mg_send_mime_file2(connection, path.c_str(), nullptr, "Referrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n");
        return 200;
    }

    static int upgrade(const mg_connection* connection, void* data)
    {
        auto& self = *static_cast<Impl*>(data);
        const auto* host = mg_get_header(connection, "Host");
        const auto* origin = mg_get_header(connection, "Origin");
        const auto* request = mg_get_request_info(connection);
        if (!request->local_uri || std::strcmp(request->local_uri, "/ws") || !host || !origin || std::string(origin) != "http://" + std::string(host)) return 1;
        std::lock_guard lock(self.mutex);
        if (self.clients.size() >= 4) return 1;
        const auto authority = "http://" + std::string(host) + "/";
        if (mg_get_context(connection) == self.local)
            return authority == "http://localhost:" + std::to_string(self.localPort) + "/" ? 0 : 1;
        return self.config.lanEnabled && (authority == self.lanUrl ||
            (self.lanNameReady && authority == lanHomeUrl)) ? 0 : 1;
    }

    static void ready(mg_connection* connection, void* data)
    {
        auto& self = *static_cast<Impl*>(data);
        std::lock_guard lock(self.mutex);
        self.clients.try_emplace(connection);
    }

    static void closed(const mg_connection* connection, void* data)
    {
        auto& self = *static_cast<Impl*>(data);
        std::lock_guard lock(self.mutex);
        if (self.pending == connection) self.pending = nullptr;
        if (self.active == connection) self.activate(nullptr);
        self.clients.erase(const_cast<mg_connection*>(connection));
    }

    static int message(mg_connection* connection, int flags, char* payload, std::size_t size, void* data)
    {
        if ((flags & 15) > 2) return 1; // CivetWeb handles ping, pong and close.
        if (flags != 0x81 || size > 1024) return 0;
        @autoreleasepool {
            id json = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:payload length:size]
                                                       options:0 error:nil];
            if (![json isKindOfClass:[NSDictionary class]]) return 0;
            auto& self = *static_cast<Impl*>(data);
            std::lock_guard lock(self.mutex);
            auto it = self.clients.find(connection);
            if (it == self.clients.end()) return 0;
            it->second.seen = now();
            self.handle(connection, it->second, json);
        }
        return 1;
    }

    mg_context* listen(const std::string& address)
    {
        const char* options[] = {"listening_ports", address.c_str(), "num_threads", "5",
                                "request_timeout_ms", "1500", "websocket_timeout_ms", "5000",
                                "enable_directory_listing", "no", "static_file_max_age", "0", nullptr};
        auto* server = mg_start(nullptr, this, options);
        if (!server) return nullptr;
        mg_set_websocket_handler(server, "/ws", upgrade, ready, message, closed, this);
        mg_set_request_handler(server, "/", http, this);
        return server;
    }

    void activate(mg_connection* client)
    {
        if (active == client) return;
        performance.flush();
        hardware.silence();
        active = client;
    }

    void revokeTablets()
    {
        for (auto& [socket, tablet] : clients) {
            if (tablet.role != Role::tablet) continue;
            if (active == socket) activate(nullptr);
            tablet.role = Role::guest;
            send(socket, @{@"type": @"unpaired"});
        }
    }

    void handle(mg_connection* connection, Client& client, NSDictionary* message)
    {
        const auto type = valueOf(message[@"type"]);
        if (type == "ping") {
            double sentAt;
            if (numeric(message[@"at"], 0, 1e12, sentAt))
                send(connection, @{@"type": @"pong", @"sentAt": @(sentAt), @"at": @(now())});
            return;
        }
        if (client.role == Role::guest) {
            const auto key = valueOf(message[@"key"]);
            if (type == "auth" && !key.empty() && mg_get_context(connection) == local && key == editorKey) {
                client.role = Role::editor;
                if (!active) activate(connection);
            } else if (type == "auth" && mg_get_context(connection) != local && config.lanEnabled &&
                       key.size() == 64 && !config.pairedDigest.empty() && digest(key) == config.pairedDigest) {
                client.role = Role::tablet;
                if (!active) activate(connection);
            } else if (type == "pair" && mg_get_context(connection) != local && config.lanEnabled &&
                       (!pending || pending == connection)) {
                pending = connection;
                pendingUntil = now() + 60000;
            }
            status(connection, client);
            return;
        }
        if (client.role == Role::tablet && !config.lanEnabled) return;
        if (type == "take") {
            activate(connection);
            status(connection, client, true);
            return;
        }
        if (client.role == Role::editor) {
            if (type == "lan") {
                const bool enabled = [message[@"enabled"] isEqual:@YES];
                if (enabled && !config.lanEnabled && active == connection) activate(nullptr);
                ++lanRequest;
                if (!enabled || !config.lanEnabled) {
                    lanUrl.clear();
                    lanNameReady = false;
                }
                config.lanEnabled = enabled;
                if (!enabled) lanNameStatus = "offline";
                else if (lanUrl.empty()) lanNameStatus = "starting";
                if (!enabled) {
                    pending = nullptr;
                    if (active && clients.at(active).role == Role::tablet) activate(nullptr);
                }
                status(connection, client);
            }
            if (type == "unpair") {
                config.pairedDigest.clear();
                pending = nullptr;
                revokeTablets();
            }
            if (type == "approve" && pending && config.lanEnabled && now() <= pendingUntil) {
                const auto token = secret();
                if (token.empty()) return;
                revokeTablets();
                config.pairedDigest = digest(token);
                auto& tablet = clients.at(pending);
                tablet.role = Role::tablet;
                send(pending, @{@"type": @"credentials", @"key": string(token)});
                auto* approved = pending;
                pending = nullptr;
                activate(approved);
                status(approved, tablet);
                status(connection, client);
            }
        }
        if (active != connection) return;
#ifdef WEBCHORDUS_NATIVE_FAUST
        if (type == "mode") {
            int mode;
            if (integer(message[@"mode"], 0, 2, mode)) {
                config.outputMode = mode;
                performance.setOutputMode(mode);
            }
            return;
        }
#endif
        if (type == "route" || type == "sync") {
            int uid, flags;
            if (!integer(message[@"uid"], INT32_MIN, INT32_MAX, uid) ||
                !integer(message[@"flags"], 0, 3, flags)) return;
            auto& routing = config.routing;
            if (type == "route") {
                int part;
                if (!integer(message[@"part"], 0, padboardPart, part) || (!uid && (flags & 2))) return;
                routing.routes[part] = {uid, bool(flags & 1), bool(flags & 2)};
                performance.setDaw(part, flags & 1);
            } else {
                if (!uid) return;
                Sync* slot = nullptr;
                for (auto& s : routing.sync) {
                    if (s.uid == uid) { slot = &s; break; }
                    if (!s.uid) slot = &s;
                }
                if (!slot) return;
                *slot = {flags ? uid : 0, bool(flags & 1), bool(flags & 2)};
            }
            hardware.configure(routing);
            performance.flush();
            status(connection,client);
            return;
        }
        if (type == "silence" || type == "allNotesOff") {
            performance.flush();
            hardware.silence();
            if (type == "allNotesOff") hardware.allNotesOff();
            return;
        }
        if (type == "retrigger") {
            RetriggerSettings next;
            int edit;
            id enabled = message[@"enabled"];
            if (!enabled || CFGetTypeID((__bridge CFTypeRef)enabled) != CFBooleanGetTypeID() ||
                !integer(message[@"edit"], 1, INT32_MAX, edit) ||
                !integer(message[@"rhythm"], 0, retriggerDivisions.size() + retriggerPatterns.size() - 1, next.rhythm) ||
                !integer(message[@"velocity"], 0, 2, next.velocity) ||
                !integer(message[@"depth"], 0, 100, next.depth) ||
                !integer(message[@"seed"], 0, INT32_MAX, next.seed)) return;
            next.enabled = [enabled boolValue];
            if (!(retrigger == next)) {
                Command command{Command::SetRetrigger};
                command.retrigger = next;
                if (performance.submit(command)) retrigger = next;
            }
            client.retriggerEdit = edit;
            status(connection, client);
            return;
        }
        if (type == "arp") {
            ArpProgram program;
            NSArray* pitches = [message[@"pitches"] isKindOfClass:[NSArray class]] ? message[@"pitches"] : nil;
            int direction;
            if (!pitches || pitches.count > program.pitches.size() ||
                !integer(message[@"direction"], 0, 2, direction) ||
                !integer(message[@"division"], 0, ArpProgram::divisions.size() - 1, program.division) ||
                !integer(message[@"gate"], 10, 90, program.gate) ||
                !integer(message[@"velocity"], 1, 127, program.velocity)) return;
            program.direction = static_cast<ArpProgram::Direction>(direction);
            id hold = message[@"hold"];
            program.hold = hold && CFGetTypeID((__bridge CFTypeRef)hold) == CFBooleanGetTypeID() && [hold boolValue];
            for (id item in pitches) {
                int pitch;
                if (!integer(item, 0, 127, pitch)) return;
                program.pitches[program.count++] = static_cast<std::uint8_t>(pitch);
            }
            if (!performance.submitArp(program))
                send(connection, @{@"type": @"resyncArp"});
            return;
        }
        Command command;
        if (type == "channel") {
            if (!integer(message[@"part"], 0, padboardPart, command.part) ||
                !integer(message[@"channel"], 1, 16, command.note)) return;
            --command.note;
            config.channels[command.part] = command.note;
            performance.setChannel(command.part, command.note);
            return;
        }
        int voiceId;
        if (!integer(message[@"id"], 1, INT32_MAX, voiceId)) return;
        command.id = static_cast<std::uint32_t>(voiceId);
        if (type == "off" || type == "cancel") {
            command.type = type == "off" ? Command::Off : Command::Cancel;
        } else if (type == "padOn") {
            NSArray* pitches = [message[@"pitches"] isKindOfClass:[NSArray class]] ? message[@"pitches"] : nil;
            if (!pitches.count || pitches.count > command.pitches.size() ||
                !integer(message[@"velocity"], 1, 127, command.velocity)) return;
            command.part = padboardPart;
            command.type = Command::On;
            for (id value in pitches) {
                int pitch;
                if (!integer(value, 0, 127, pitch)) return;
                const auto end = command.pitches.begin() + command.pitchCount;
                if (std::find(command.pitches.begin(), end, pitch) != end) return;
                command.pitches[command.pitchCount++] = static_cast<std::uint8_t>(pitch);
            }
            if (command.pitchCount == 1 && [message[@"drum"] isEqual:@YES]) command.type = Command::DrumPad;
        } else {
            if (!integer(message[@"part"], 0, 1, command.part) ||
                !integer(message[@"note"], 0, 127, command.note) ||
                !integer(message[@"velocity"], 1, 127, command.velocity)) return;
            if (type == "on") command.type = Command::On;
            else if (type == "schedule") {
                int revision;
                if (!integer(message[@"revision"], 0, INT32_MAX, revision) ||
                    !numeric(message[@"beat"], -1e9, 1e9, command.beat) ||
                    !numeric(message[@"until"], command.beat, command.beat + 8, command.until) ||
                    std::abs(command.beat - transport.beat) > 4) return;
                command.type = Command::Schedule;
                command.revision = static_cast<std::uint32_t>(revision);
            } else return;
        }
        performance.submit(command);
    }

    void status(mg_connection* connection, Client client, bool takeAccepted = false)
    {
        NSMutableArray* routes = [NSMutableArray array];
        NSMutableArray* ports = [NSMutableArray array];
        NSMutableArray* sync = [NSMutableArray array];
        if (client.role != Role::guest) {
            for (auto r : config.routing.routes)
                [routes addObject:@{@"uid": @(r.uid), @"daw": @(r.daw), @"hardware": @(r.hardware)}];
            for (auto s : config.routing.sync) if (s.uid)
                [sync addObject:@{@"uid": @(s.uid), @"clock": @(s.clock), @"transport": @(s.transport)}];
            for (const auto& p : hardware.devices())
                [ports addObject:@{@"uid": @(p.uid), @"name": string(p.name), @"status": string(p.status),
                    @"syncing": @(p.syncing)}];
        }
        send(connection, @{
            @"routes": routes, @"ports": ports, @"sync": sync,
            @"type": @"hello", @"authorized": @(client.role != Role::guest),
            @"owner": @(connection == active), @"editor": @(client.role == Role::editor),
            @"takeAccepted": @(takeAccepted),
            @"channels": @[@(config.channels[0] + 1), @(config.channels[1] + 1), @(config.channels[padboardPart] + 1)],
            @"lan": @(config.lanEnabled), @"url": string(lanUrl),
            @"homeUrl": lanNameReady ? @(lanHomeUrl) : @"", @"lanStatus": @(lanNameStatus),
            @"pending": @(client.role == Role::editor ? pending != nullptr : pending == connection),
            @"paired": @(!config.pairedDigest.empty()),
            @"retriggerEdit": @(client.retriggerEdit),
            @"retrigger": @{@"enabled": @(retrigger.enabled), @"rhythm": @(retrigger.rhythm),
                @"velocity": @(retrigger.velocity), @"depth": @(retrigger.depth), @"seed": @(retrigger.seed)}
#ifdef WEBCHORDUS_NATIVE_FAUST
            , @"faust": @YES, @"mode": @(config.outputMode)
#endif
        });
    }

    void work()
    {
        mg_context* lan = nullptr;
        LanAddress bound;
        LanName name;
        int lanPort = 0;
        auto nextScan = 0.0;
        auto nextStatus = 0.0;
        auto nextNameRetry = 0.0;
        std::uint32_t scannedRequest = 0;
        while (!stopping.load()) {
            @autoreleasepool {
                bool enabled;
                bool tabletConnected;
                std::uint32_t request;
                {
                    std::lock_guard lock(mutex);
                    enabled = config.lanEnabled;
                    request = lanRequest;
                    tabletConnected = pending || std::any_of(clients.begin(), clients.end(), [](const auto& entry) {
                        return entry.second.role == Role::tablet;
                    });
                }
                const auto time = now();
                const bool scan = time >= nextScan || request != scannedRequest || (lan && !enabled);
                if (scan) {
                    scannedRequest = request;
                    nextScan = time + 1000;
                    const auto address = enabled ? lanAddress() : LanAddress{};
                    if (address.ip != bound.ip || address.interfaceIndex != bound.interfaceIndex) {
                        {
                            std::lock_guard lock(mutex);
                            lanUrl.clear();
                            lanNameReady = false;
                        }
                        name.stop();
                        if (lan) mg_stop(lan);
                        lan = nullptr;
                        lanPort = 0;
                        bound = address;
                    }
                    if (!bound.ip.empty() && (!lan || (lanPort != lanHomePort && !tabletConnected))) {
                        auto* listener = listen(bound.ip + ":" + std::to_string(lanHomePort));
                        if (!listener && !lan) {
                            listener = listen(bound.ip + ":8766");
                            if (!listener) listener = listen(bound.ip + ":0");
                        }
                        mg_server_port port{};
                        if (listener && mg_get_server_ports(listener, 1, &port) == 1) {
                            if (lan) mg_stop(lan);
                            lan = listener;
                            lanPort = port.port;
                        } else if (listener) {
                            mg_stop(listener);
                        }
                    }
                }
                if (lanPort == lanHomePort) {
                    if (name.status() == LanName::Idle ||
                        ((name.status() == LanName::Conflict || name.status() == LanName::Unavailable) && time >= nextNameRetry)) {
                        name.start(bound.ip.c_str(), bound.interfaceIndex);
                        nextNameRetry = time + 5000;
                    }
                    name.update();
                }
                std::lock_guard lock(mutex);
                if (request == lanRequest) {
                    if (scan) lanUrl = lan ? "http://" + bound.ip + ":" + std::to_string(lanPort) + "/" : "";
                    lanNameReady = name.status() == LanName::Ready;
                    switch (name.status()) {
                        case LanName::Probing: lanNameStatus = "probing"; break;
                        case LanName::Ready: lanNameStatus = "ready"; break;
                        case LanName::Conflict: lanNameStatus = "nameBusy"; break;
                        case LanName::Unavailable: lanNameStatus = "unavailable"; break;
                        case LanName::Idle: lanNameStatus = lan ? "portBusy" : bound.ip.empty() ? "offline" : "unavailable"; break;
                    }
                }
                Transport latest;
                while (performance.readTransport(latest)) transport = latest;
#ifdef WEBCHORDUS_ARP_TRACE
                ArpTrace trace;
                while (performance.readArpTrace(trace)) {
                    const auto* kind = trace.offset < 0 ? "block" : trace.on ? "on" : "off";
                    os_log(OS_LOG_DEFAULT,
                        "webchordus Arp: kind=%{public}s reason=%{public}s ppqJump=%d sampleJump=%d play=%d rec=%d "
                        "flags=0x%x wrap=%d loop=[%.9f,%.9f) ppq=%.9f sample=%lld hasSample=%d frames=%d blockOffset=%d "
                        "beatPerFrame=%.12f stops=%u generation=%u pitches=%d grid=%.9f target=%.9f event=%.9f "
                        "offset=%d channel=%d noteId=%d attempted=%d accepted=%d",
                        kind, trace.reason, trace.ppqJump, trace.sampleJump, trace.clock.playing, trace.clock.recording,
                        trace.clock.contextFlags, trace.wrap, trace.clock.loopStart, trace.clock.loopEnd,
                        trace.clock.beat, static_cast<long long>(trace.clock.sample), trace.clock.hasSample,
                        trace.frames, trace.blockOffset, trace.clock.beatPerFrame, trace.clock.processingStops, trace.generation, trace.pitches, trace.gridBeat,
                        trace.targetBeat, trace.eventBeat, trace.offset, trace.channel, trace.noteId, trace.attempted, trace.sent);
                }
#endif
                if (pending && time >= pendingUntil) pending = nullptr;
                if (active && (time - clients.at(active).seen > 2500 ||
                    (!enabled && clients.at(active).role == Role::tablet))) activate(nullptr);
                ArpEvent event;
                while (performance.readArpEvent(event)) {
                    if (!active || event.generation != performance.currentGeneration()) continue;
                    send(active, @{
                        @"type": @"arpNote", @"on": @(event.on), @"id": @(event.key),
                        @"index": @(event.index), @"division": @(event.division),
                        @"note": @(event.note), @"velocity": @(event.velocity)
                    });
                }
                for (const auto& [socket, client] : clients) {
                    if (time - client.seen > 2500) continue;
                    if (time >= nextStatus) status(socket, client);
                    if (client.role == Role::guest) continue;
                    const bool fresh = transport.valid && time - transport.time < 300;
                    send(socket, @{
                        @"type": @"transport", @"valid": @(fresh), @"playing": @(fresh && transport.playing),
                        @"beat": @(transport.beat), @"bpm": @(transport.tempo), @"at": @(transport.time),
                        @"revision": @(transport.revision), @"barRevision": @(transport.barRevision),
                        @"loopOffset": @(transport.loopOffset), @"loopStart": @(transport.loopStart),
                        @"loopEnd": @(transport.loopEnd), @"barStart": @(transport.barStart),
                        @"boundaryBeat": @(transport.boundaryBeat), @"boundaryTime": @(transport.boundaryTime),
                        @"numerator": @(transport.numerator), @"denominator": @(transport.denominator)
                    });
                }
                if (time >= nextStatus) nextStatus = time + 200;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        name.stop();
        if (lan) mg_stop(lan);
    }
};

Bridge::Bridge(Performance& performance, Hardware& hardware) : impl(std::make_unique<Impl>(performance, hardware)) {}
Bridge::~Bridge() = default;

std::string Bridge::open(const std::filesystem::path& assets)
{
    std::lock_guard lock(impl->mutex);
    if (!impl->local) {
        if (impl->editorKey.empty() || assets.empty()) return {};
        impl->assets = assets;
        impl->local = impl->listen("127.0.0.1:0");
        mg_server_port port{};
        if (!impl->local || mg_get_server_ports(impl->local, 1, &port) != 1) return {};
        impl->localPort = port.port;
        impl->worker = std::thread([self = impl.get()] { self->work(); });
    }
    return "http://localhost:" + std::to_string(impl->localPort) + "/#editor=" + impl->editorKey;
}

Settings Bridge::settings() const
{
    std::lock_guard lock(impl->mutex);
    return impl->config;
}

void Bridge::restore(const Settings& settings)
{
    std::lock_guard lock(impl->mutex);
    if (impl->config.lanEnabled != settings.lanEnabled) {
        ++impl->lanRequest;
        impl->lanUrl.clear();
        impl->lanNameReady = false;
        impl->lanNameStatus = settings.lanEnabled ? "starting" : "offline";
    }
    impl->config = settings;
    impl->hardware.cancel();
    impl->hardware.configure(settings.routing);
    for (int part = 0; part < 3; ++part)
        impl->performance.setDaw(part, settings.routing.routes[part].daw);
#ifndef WEBCHORDUS_NATIVE_FAUST
    impl->config.outputMode = 0;
#endif
    impl->performance.setOutputMode(impl->config.outputMode);
    impl->performance.flush();
    for (std::size_t part = 0; part < settings.channels.size(); ++part)
        impl->performance.setChannel(static_cast<int>(part), settings.channels[part]);
}
}
