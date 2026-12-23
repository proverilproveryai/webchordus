#pragma once
#include "hardware.hpp"
#include <bitset>
#include <map>

namespace webchordus {
// Single consumer. Driver owns platform resources. Mock drivers use the
// same acquisition, scheduling, recovery and release paths as CoreMIDI.
template<class Driver>
class Delivery {
    struct Output : MidiDestination {
        typename Driver::Lease lease;
        unsigned endpoint = 0;
        int uid = 0;
        bool failed = false;
        double last = 0;
        double lastTick = 0;
    };
    struct Pending {
        Wire event;
        uint64_t order;
        bool operator<(const Pending& rhs) const {
            return event.time == rhs.event.time ? order > rhs.order : event.time > rhs.event.time;
        }
    };
    HardwareBus& bus;
    Driver& driver;
    std::map<int, Output> outputs;
    std::map<int, std::bitset<16 * 128>> disconnected;
    std::array<Pending,4096> pending{};
    size_t size = 0;
    uint64_t order = 0;
    unsigned epoch = 0, notes = 0;

    void send(Output& out, double time, int status, int a = 0, int b = 0) {
        out.last = std::max(out.last, time);
        if (!driver.send(out.endpoint,out.last,status,a,b)) {
            out.failed = true;
            if ((status & 0xf0) == 0x80) disconnected[out.uid].set((status & 15)*128 + a);
        }
    }

    void release(Output& out, bool stop) {
        out.release(stop,[&](int s, int a, int b){ send(out, 0, s, a, b); });
    }

    void recover(Output& out) {
        auto old = disconnected.find(out.uid);
        if (old == disconnected.end() || !bus.live.load()) return;
        auto keys = old->second;
        disconnected.erase(old);
        for (int key = 0; key < 16*128; ++key)
            if (keys[key]) send(out,0,0x80 | (key/128),key%128);
    }

public:
    Delivery(HardwareBus& b, Driver& d) : bus(b), driver(d) {}
    ~Delivery() {
        for (auto& pair : outputs) release(pair.second,true);
    }
    std::vector<Port> scan(const Routing& config) {
        std::map<int, unsigned> found;
        std::vector<Port> list;
        driver.discover(found,list);
        for (auto i = outputs.begin(); i != outputs.end();) {
            auto& out = i->second;
            if (found[i->first] != out.endpoint || !config.uses(i->first) || out.failed) {
                if (config.uses(i->first)) {
                    for (int k = 0; k < out.voices.count; ++k) {
                        auto key = out.voices.held[k];
                        disconnected[i->first].set(key.channel*128 + key.pitch);
                    }
                    bus.silence();
                }
                release(out,true);
                i = outputs.erase(i);
            } else ++i;
        }
        for (auto& entry : list) {
            int uid = entry.uid;
            if (!found[uid]) { entry.status = "ambiguous"; continue; }
            if (!config.uses(uid)) continue;
            auto& out = outputs[uid];

            if (!out.endpoint) {
                if (!out.lease.acquire(uid)) {
                    entry.status = "busy";
                    outputs.erase(uid);
                    continue;
                }
                out.uid = uid;
                out.endpoint = found[uid];
                recover(out);
            }
            Sync next{};
            for (auto s : config.sync) if (s.uid == uid) next = s;
            if (out.running && !next.transport) { send(out,0,0xfc); out.running = false; }
            out.sync = next;
            entry.syncing = !out.failed && bus.live.load() &&
                (out.running || (next.clock && out.lastTick && bus.heartbeat.load() - out.lastTick < 300));
            entry.status = out.failed ? "error" : "ready";
        }

        return list;
    }

private:
    void deliver(const Wire& w) {
        if (w.uid && w.notes != bus.notes.load()) return;
        if (w.uid && notes != w.notes) {
            for (auto& pair : outputs) release(pair.second,false);
            notes = w.notes;
        }
        for (auto& pair : outputs) {
            if (w.uid && pair.first != w.uid) continue;
            auto& out = pair.second;
            if (out.failed) continue;
            recover(out);
            if (out.failed) continue;
            if (w.status == 0xf8 && out.sync.clock) out.lastTick = w.time;
            out.deliver(w,[&](int s, int a, int b){ send(out,w.time,s,a,b); });
        }
    }

public:
    void pump(double now, bool global = false) {
        const auto token = bus.epoch.load(), generation = bus.notes.load();
        if (epoch != token || notes != generation) {
            for (auto& pair : outputs) release(pair.second, epoch != token);
            if (epoch != token) size = 0;
            epoch = token;
            notes = generation;
        }
        if (global && bus.live.load()) {
            for (auto& pair : outputs)
                for (int c = 0; c < 16; ++c) send(pair.second,0,0xb0 | c,123);
        }
        Wire w;
        for (int n = 0; n < 4096 && bus.queue.pop(w); ++n) {
            if (w.epoch != bus.epoch.load()) continue;
            if (w.epoch != epoch) {
                for (auto& pair : outputs) release(pair.second,true);
                size = 0;
                epoch = w.epoch;
            }
            if (size == pending.size()) { bus.cancel(); break; }
            pending[size++] = {w,order++};
            std::push_heap(pending.begin(),pending.begin()+size);
        }
        while (size && pending.front().event.time <= now + .5 && epoch == bus.epoch.load()) {
            std::pop_heap(pending.begin(),pending.begin()+size);
            deliver(pending[--size].event);
        }

    }
};
}
