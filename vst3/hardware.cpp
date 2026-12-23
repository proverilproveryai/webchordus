#include "midi-delivery.hpp"
#include <CoreMIDI/CoreMIDI.h>
#include <mach/mach_time.h>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#include <mutex>
#include <thread>

namespace webchordus {
namespace {
double nowMs() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

std::string nameOf(MIDIObjectRef object, CFStringRef property) {
    CFStringRef value = nullptr;
    if (!object || MIDIObjectGetStringProperty(object, property, &value) || !value) return {};
    char text[1024]{};
    const bool valid = CFStringGetCString(value, text, sizeof(text), kCFStringEncodingUTF8);
    CFRelease(value);
    return valid ? text : "";
}

struct CoreMidi {
    struct Lease {
        int lock = -1;
        ~Lease() { if (lock >= 0) close(lock); }
        bool acquire(int uid) {
            // Cover separate Bitwig plug-in host processes.
            const auto path = "/tmp/webchordus-" + std::to_string(getuid()) + "-" + std::to_string(uid);
            lock = open(path.c_str(), O_CREAT|O_RDWR|O_CLOEXEC|O_NOFOLLOW, 0600);
            return lock >= 0 && !flock(lock, LOCK_EX|LOCK_NB);
        }
    };
    MIDIClientRef client = 0;
    MIDIPortRef port = 0;
    mach_timebase_info_data_t base{};
    bool start() {
        mach_timebase_info(&base);
        return !MIDIClientCreate(CFSTR("webchordus"),nullptr,nullptr,&client) &&
            !MIDIOutputPortCreate(client,CFSTR("webchordus Out"),&port);
    }
    ~CoreMidi() {
        if (port) MIDIPortDispose(port);
        if (client) MIDIClientDispose(client);
    }
    void discover(std::map<int,unsigned>& found, std::vector<Port>& list) {
        const auto count = MIDIGetNumberOfDestinations();
        for (ItemCount i = 0; i < count; ++i) {
            auto dest = MIDIGetDestination(i);
            SInt32 uid = 0, offline = 0;
            if (!dest || MIDIObjectGetIntegerProperty(dest,kMIDIPropertyUniqueID,&uid) || !uid) continue;
            MIDIObjectGetIntegerProperty(dest,kMIDIPropertyOffline,&offline);
            if (offline) continue;
            if (!found.emplace(uid,dest).second) { found[uid] = 0; continue; }
            MIDIEntityRef entity = 0;
            MIDIDeviceRef device = 0;
            if (!MIDIEndpointGetEntity(dest,&entity) && entity) MIDIEntityGetDevice(entity,&device);
            const auto name = nameOf(device,kMIDIPropertyName);
            list.push_back({uid, (name.empty() ? "" : name + " / ") + nameOf(dest,kMIDIPropertyDisplayName), "online"});
        }
    }
    bool send(unsigned endpoint, double time, int status, int a, int b) {
        const Byte bytes[] = {Byte(status), Byte(a), Byte(b)};
        MIDIPacketList list{};
        auto packet = MIDIPacketListInit(&list);
        // Keep the system queue short. Never flush another client's destination.
        const double delay = std::max(0., time - nowMs());
        auto stamp = mach_absolute_time() + uint64_t(delay * 1e6 * base.denom / base.numer);
        return MIDIPacketListAdd(&list, sizeof(list), packet, stamp, status >= 0xf8 ? 1 : 3, bytes)
            && !MIDISend(port, endpoint, &list);
    }
};
}

struct Hardware::Impl {
    HardwareBus& bus;
    std::mutex mutex;
    Routing requested;
    std::vector<Port> devices;
    std::atomic<bool> dirty{true}, quit{false}, global{false};
    std::thread worker;

    explicit Impl(HardwareBus& b) : bus(b) {}
    void start() {
        if (!worker.joinable()) worker = std::thread([this] { work(); });
    }
    ~Impl() {
        quit.store(true);
        if (worker.joinable()) worker.join();
    }

    void work() {
        CoreMidi driver;
        if (!driver.start()) return;
        auto delivery = std::make_unique<Delivery<CoreMidi>>(bus,driver);
        double next = 0, expired = 0;
        while (!quit.load()) {
            const double time = nowMs();
            if (dirty.exchange(false) || time >= next) {
                Routing config;
                {
                    std::lock_guard guard(mutex);
                    config = requested;
                }
                auto list = delivery->scan(config);
                std::lock_guard guard(mutex);
                devices = std::move(list);
                next = time + 500;
            }
            const double heartbeat = bus.heartbeat.load();
            if (heartbeat != expired && time - heartbeat > 300) { bus.suspend(); expired = heartbeat; }
            delivery->pump(nowMs(),global.exchange(false));
            std::this_thread::sleep_for(std::chrono::microseconds(bus.armed.load() ? 200 : 10000));
        }
    }
};

Hardware::Hardware() : impl(std::make_unique<Impl>(*this)) {}
Hardware::~Hardware() = default;
void Hardware::configure(const Routing& config) {
    std::lock_guard guard(impl->mutex);
    bool active = false;
    for (int i = 0; i < 3; ++i) {
        auto r = config.routes[i];
        ports[i].store(r.hardware ? r.uid : 0);
        active |= r.hardware && r.uid;
    }
    for (auto s : config.sync) active |= s.uid && (s.clock || s.transport);
    impl->requested = config;
    impl->dirty.store(true);
    silence();
    armed.store(active);
    if (active) impl->start();
}
std::vector<Port> Hardware::devices() {
    std::lock_guard guard(impl->mutex);
    impl->start();
    return impl->devices;
}
void Hardware::allNotesOff() { impl->global.store(true); }
}
