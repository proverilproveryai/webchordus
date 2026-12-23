#pragma once
#include "performance.hpp"
#include <memory>
#include <string>
#include <vector>

namespace webchordus {
struct Route {
    int uid = 0;
    bool daw = true;
    bool hardware = false;
};
struct Sync {
    int uid = 0;
    bool clock = false;
    bool transport = false;
};
struct Routing {
    std::array<Route, 3> routes{};
    std::array<Sync, 16> sync{};

    template<class Stream>
    bool save(Stream& io) const {
        for (auto r : routes)
            if (!io.writeInt32(r.uid) || !io.writeInt32(r.daw | (r.hardware << 1))) return false;
        for (auto s : sync)
            if (!io.writeInt32(s.uid) || !io.writeInt32(s.clock | (s.transport << 1))) return false;
        return true;
    }

    template<class Stream>
    bool load(Stream& io) {
        int32_t flags;
        for (auto& r : routes) {
            if (!io.readInt32(r.uid) || !io.readInt32(flags) || flags < 0 || flags > 3 ||
                ((flags & 2) && !r.uid)) return false;
            r.daw = flags & 1;
            r.hardware = flags & 2;
        }
        for (auto& s : sync) {
            if (!io.readInt32(s.uid) || !io.readInt32(flags) || flags < 0 || flags > 3 ||
                (!s.uid && flags)) return false;
            for (auto& previous : sync) {
                if (&previous == &s) break;
                if (s.uid && previous.uid == s.uid) return false;
            }
            s.clock = flags & 1;
            s.transport = flags & 2;
        }
        return true;
    }

    bool uses(int uid) const {
        for (auto r : routes) if (r.hardware && r.uid == uid) return true;
        for (auto s : sync) if (s.uid == uid && (s.clock || s.transport)) return true;
        return false;
    }
};
struct Port {
    int uid;
    std::string name;
    std::string status;
    bool syncing = false;
};

// Wire events are produced only by process(). Two epochs let a surface
// handoff cancel notes without restarting a running external sequencer.
struct Wire {
    double time = 0; // milliseconds, steady_clock
    unsigned epoch = 0, notes = 0;
    int uid = 0;
    int status = 0, a = 0, b = 0;
    int part = 0, id = 0;
};

struct Ledger {
    struct Key { int part, id, channel, pitch; };
    std::array<Key, 257> held{};
    int count = 0;

    template<class Send>
    void note(const Wire& w, Send send) {
        const int channel = w.status & 15;
        if ((w.status & 0xf0) == 0x90) {
            if (count == int(held.size())) return;
            bool first = true;
            for (int i = 0; i < count; ++i)
                if (held[i].channel == channel && held[i].pitch == w.a) first = false;
            held[count++] = {w.part, w.id, channel, w.a};
            if (first) send(w.status, w.a, w.b);
        } else {
            for (int i = 0; i < count; ++i) {
                const auto k = held[i];
                if (k.id != w.id || k.part != w.part || k.channel != channel || k.pitch != w.a) continue;
                held[i] = held[--count];
                for (int j = 0; j < count; ++j)
                    if (held[j].channel == channel && held[j].pitch == w.a) return;
                send(0x80 | channel, w.a, 0);
                return;
            }
        }
    }

    template<class Send>
    void release(Send send) {
        while (count) {
            const auto k = held[count - 1];
            note({0,0,0,0,0x80 | k.channel,k.pitch,0,k.part,k.id}, send);
        }
    }
};

struct MidiDestination {
    Ledger voices;
    Sync sync;
    bool running = false;

    template<class Send>
    void deliver(const Wire& w, Send send) {
        if (w.uid) return voices.note(w, send);
        if (w.status == 0xf8 && sync.transport && !running) {
            // A device joined an already running host.
            if (w.b >= 0) send(0xf2,w.a,w.b);
            send(0xfb,0,0);
            running = true;
        }
        if (w.status == 0xf8 ? !sync.clock : !sync.transport) return;
        send(w.status,w.a,w.b);
        if (w.status == 0xfa || w.status == 0xfb) running = true;
        if (w.status == 0xfc) running = false;
    }

    template<class Send>
    void release(bool stop, Send send) {
        voices.release(send);
        if (stop && running) { send(0xfc,0,0); running = false; }
    }
};

enum class ClockSource { ExternalDAW, Internal };
class HostClock {
    double expected = 0, phase = 0;
    bool running = false;
public:
    static constexpr ClockSource source = ClockSource::ExternalDAW;
    bool playing() const { return running; }
    template<class Send>
    void block(const Transport& t, int frames, Send send) {
        if (!t.valid || !t.playing || !(t.beatPerFrame > 0) || t.tempo > 1000) {
            if (running) send(0xfc, 0, 0);
            running = false;
            fresh = true;
            return;
        }
        const double step = t.beatPerFrame;
        const double loop = t.loopEnd - t.loopStart;
        const bool wrap = loop > 0 && expected >= t.loopEnd - 2*step &&
            std::abs(t.beat + loop - expected) < .05;
        const bool seek = running && !wrap && std::abs(t.beat - expected) > std::max(.001, 4*step);
        if (!running || seek) {
            if (seek) send(0xfc, 0, 0);
            if (t.beat <= step/2) send(0xfa, 0, 0);
            else {
                if (t.beat < 4096) send(0xf2, int(std::floor(t.beat * 4 + 1e-8)), 0);
                send(0xfb, 0, 0);
            }
            phase = t.beat;
        } else if (!wrap) {
            // Correct small host rounding differences without counting an edge twice.
            phase += t.beat - expected;
        }
        running = true;
        const double end = phase + frames * step;
        if (seek || fresh) tick = std::ceil((phase - .5*step) * 24);
        fresh = false;
        for (int n = 0; n < 512 && tick/24.0 < end - .5*step; ++n, ++tick) {
            const int offset = std::clamp(int(std::llround((tick/24.0 - phase)/step)), 0, frames-1);
            send(0xf8, t.beat >= 0 && t.beat < 4096 ? int(t.beat*4) : -1, offset);
        }
        phase = end;
        expected = t.beat + frames * step;
    }
private:
    bool fresh = true;
    double tick = 0;
};

class HardwareBus {
    HostClock clock;
    unsigned current = 0, generation = 0;
    double start = 0, ms = 0, next = 0;
    bool enabled = false;
    void push(Wire w) {
        if (!queue.push(w)) { cancel(); enabled = false; }
    }
public:
    Queue<Wire, 4096> queue;
    std::atomic<unsigned> epoch{1}, notes{1};
    std::atomic<int> ports[3]{{0},{0},{0}};
    std::atomic<bool> armed{false}, live{false};
    std::atomic<double> heartbeat{0};
    void cancel() { epoch.fetch_add(1); }
    void suspend() { live.store(false); cancel(); }
    void silence() { notes.fetch_add(1); }

    void begin(const Transport& t, int frames, double rate, bool realtime) {
        enabled = realtime && armed.load() && rate >= 1000;
        if (!enabled) {
            if (current) { suspend(); current = 0; }
            return;
        }
        heartbeat.store(t.time);
        live.store(true);
        if (clock.playing() && (!t.valid || !t.playing)) cancel();
        const auto token = epoch.load();
        if (current != token) { clock = {}; current = token; next = 0; }
        generation = notes.load();
        // A short scheduling lead absorbs normal callback jitter. Re-anchor
        // after stalls instead of emitting a backlog of late clocks.
        start = next && std::abs(next - t.time - 1.) < 1. ? next : t.time + 1.;
        ms = 1000 / rate;
        next = start + frames * ms;
        clock.block(t, frames, [&](int status, int value, int offset) {
            if (status == 0xfc) {
                cancel();
                current = epoch.load();
            } else if (enabled) {
                push({start + ms*offset, current, generation, 0, status, value & 127, value >> 7});
            }
        });
    }
    void play(const OutputNote& note) {
        if (!enabled) return;
        const int uid = ports[note.part].load();
        if (uid) push({start + ms*note.offset, current, generation, uid,
            (note.on ? 0x90 : 0x80) | note.channel, note.note, note.velocity, note.part, note.id});
    }
};

class Hardware : public HardwareBus {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    Hardware();
    ~Hardware();
    void configure(const Routing&);
    std::vector<Port> devices();
    void allNotesOff();
};
}

