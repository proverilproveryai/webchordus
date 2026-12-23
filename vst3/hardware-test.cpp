#include "midi-delivery.hpp"
#include <iostream>
#include <stdexcept>
using namespace webchordus;

void check(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

struct Memory {
    std::vector<int> data;
    size_t index = 0;
    bool writeInt32(int n) { data.push_back(n); return true; }
    bool readInt32(int& n) {
        if (index == data.size()) return false;
        n = data[index++];
        return true;
    }
};

void testRouting() {
    Routing config;
    check(!config.uses(42) && config.routes[2].daw, "unsafe legacy default");
    config.routes = {{{42,true,true},{42,false,true},{-7,true,true}}};
    config.sync[0] = {42,true,true};
    Memory stream;
    Routing copy;
    check(config.save(stream) && copy.load(stream) && copy.uses(-7) && copy.sync[0].clock &&
          copy.sync[0].transport && !copy.routes[1].daw, "state roundtrip");
    stream.index = 0;
    stream.data.pop_back();
    check(!copy.load(stream), "truncated state");
    Performance engine;
    HardwareBus bus;
    bus.armed = true;
    MidiDestination first, second;
    std::vector<int> daw, usb;
    auto send = [&](int status, int a, int b) {
        check(a == 60 && (status < 0x90 || b == 99), "note or velocity");
        usb.push_back(status);
    };
    auto block = [&] {
        bus.begin({},128,48000,true);
        engine.process({},128,[&](OutputNote n) {
            daw.push_back((n.on ? 0x90 : 0x80) | n.channel);
            return true;
        },[&](OutputNote n){bus.play(n);});
        Wire w;
        while (bus.queue.pop(w)) (w.uid == 42 ? first : second).deliver(w,send);
    };
    auto play = [&](int part, unsigned id, bool on) {
        Command c;
        c.type = on ? Command::On : Command::Off;
        c.id = id;
        c.part = part;
        c.note = 60;
        c.velocity = 99;
        engine.submit(c);
        block();
    };
    for (int i=0; i<3; ++i) {
        engine.setDaw(i,config.routes[i].daw);
        bus.ports[i] = config.routes[i].uid;
        play(i,i+1,true);
    }
    check(daw == std::vector<int>({0x91,0x90}) && usb == std::vector<int>({0x91,0x92,0x90}), "fanout");
    check(first.voices.count == 2 && second.voices.count == 1, "wrong port");
    engine.setChannel(1,1);
    block();
    check(usb.back() == 0x82,"release original channel");
    play(1,4,true);
    play(0,1,false);
    check(daw.back() == 0x81 && usb.size() == 4, "overlap");
    play(1,4,false);
    check(usb.back() == 0x81, "final release");
    second.release(false,send);
    bus.ports[2] = 42;
    play(2,3,false);
    check(usb.back() == 0x80 && usb.size() == 6, "port switch");
    play(2,5,true);
    engine.flush();
    block();
    check(usb.back() == 0x80 && !first.voices.count, "owner loss");
    play(2,6,true);
    auto disconnected = first.voices;
    first.release(true,send);
    disconnected.release(send);
    check(!disconnected.count && !first.voices.count && usb.back() == 0x80, "reconnect cleanup");
}

void timing(int bpm) {
    const int rate = 48000, seconds = 600;
    HardwareBus bus;
    bus.armed = true;
    Transport t;
    t.valid = t.playing = true;
    t.tempo = bpm;
    t.beatPerFrame = bpm / (60. * rate);
    const double interval = 60000. / (24 * bpm);
    int ticks = 0, starts = 0;
    double previous = 0, peak = 0, drift = 0;
    for (int frame = 0; frame < rate*seconds;) {
        const int length = std::min(rate*seconds-frame,257);
        t.time = frame*1000./rate;
        t.beat = frame*t.beatPerFrame;
        bus.begin(t,length,rate,true);
        Wire w;
        while (bus.queue.pop(w)) {
            if (w.status == 0xfa) ++starts;
            else {
                check(w.status == 0xf8, "unexpected seek");
                if (ticks) peak = std::max(peak,std::abs(w.time-previous-interval));
                drift = std::max(drift,std::abs(w.time-1-ticks*interval));
                previous = w.time;
                ++ticks;
            }
        }
        frame += length;
    }
    std::cout << bpm << " BPM, ticks " << ticks << ", interval " << interval
              << " ms, peak interval error " << peak << " ms, peak phase error " << drift << " ms\n";
    check(starts == 1 && ticks == bpm*24*seconds/60 && peak < .021 && drift < .0105, "clock drift");
}

void testTransport() {
    HardwareBus bus;
    bus.armed = true;
    Transport t;
    t.playing = t.valid = true;
    t.tempo = 120;
    t.loopEnd = 1;
    t.beatPerFrame = 1./24000;
    MidiDestination out;
    out.sync = {42,true,true};
    std::vector<int> events;
    auto send = [&](int s, int, int){events.push_back(s);};
    auto block = [&](double beat, int length) {
        t.beat = beat;
        bus.begin(t,length,48000,true);
        Wire w;
        while (bus.queue.pop(w)) out.deliver(w,send);
        t.time += length/48.;
    };
    block(0,24000);
    block(0,24000);
    check(events.size() == 49 && events[0] == 0xfa && events.back() == 0xf8,"loop");
    t.loopEnd = 0;
    t.beat = 5;
    bus.begin(t,2000,48000,true);
    Wire w;
    check(bus.queue.pop(w) && w.status == 0xf2 && w.a == 20 && bus.queue.pop(w) && w.status == 0xfb,"seek");
    unsigned before = w.epoch;
    t.playing = false;
    bus.begin(t,256,48000,true);
    check(bus.queue.pop(w) && w.epoch == before && w.epoch != bus.epoch.load(),"pending tick survived stop");
    while (bus.queue.pop(w)) {}
    out.release(true,send);
    check(events.back() == 0xfc,"stop");
    t.playing = true;
    block(5,1000);
    check(events[events.size()-2] == 0xfb && events.back() == 0xf8,"continue");
    t.valid = false;
    block(0,256);
    t.valid = true;
    block(0,256);
    check(events[events.size()-2] == 0xfa,"restart");
    bus.begin(t,1000,48000,false);
    check(!bus.queue.pop(w),"offline");
    bus.ports[0] = 42;
    bus.begin({},256,48000,true);
    before = bus.epoch.load();
    for (int i=0; i<5000; ++i) bus.play({true,0,1,60,99,i,0});
    check(before != bus.epoch.load(), "overflow");
}

void ramp() {
    HostClock clock;
    Transport t;
    t.valid = t.playing = true;
    int count = 0;
    for (int i=0; i<10000; ++i) {
        t.tempo = i < 5000 ? 60 + i*.024 : 90;
        t.beatPerFrame = t.tempo / 2880000;
        clock.block(t,512,[&](int s, int, int offset) {
            if (s == 0xf8) ++count;
            else check(i == 0 && s == 0xfa,"tempo change restarted transport");
            check(offset >= 0 && offset < 512,"offset");
        });
        t.beat += 512*t.beatPerFrame;
    }
    check(count == std::ceil((t.beat-.5*t.beatPerFrame)*24),"tempo ramp");
}

struct Mock {
    struct Lease {
        inline static bool taken = false;
        bool owner = false;
        bool acquire(int) { if (taken) return false; return owner = taken = true; }
        ~Lease() { if (owner) taken = false; }
    };
    unsigned endpoint = 1;
    std::vector<int> bytes;
    void discover(std::map<int,unsigned>& found, std::vector<Port>& list) {
        if (endpoint) {
            found[42] = endpoint;
            list.push_back({42,"mock","online"});
        }
    }
    bool send(unsigned dest, double, int status, int a, int) {
        if (dest != endpoint) return false;
        if ((status & 0xf0) == 0xb0) check(a == 123,"wrong CC");
        bytes.push_back(status);
        return true;
    }
};

void testDelivery() {
    Routing config;
    config.sync[0] = {42,true,true};
    HardwareBus bus;
    Mock mock;
    auto& sent = mock.bytes;
    {
        Delivery<Mock> output(bus,mock);
        check(output.scan(config)[0].status == "ready","open");
        auto other = std::make_unique<Delivery<Mock>>(bus,mock);
        check(other->scan(config)[0].status == "busy","double owner");
        bus.armed = true;
        bus.ports[0] = bus.ports[1] = 42;
        Transport t;
        t.tempo = 120;
        t.valid = t.playing = true;
        t.beatPerFrame = 1./24000;
        bus.begin(t,4000,48000,true);
        const OutputNote note{true,0,0,64,100,1,0};
        bus.play(note);
        bus.play({true,1,0,64,100,2,0});
        output.pump(0);
        check(sent.empty(),"sent too early");
        output.pump(1);
        check(sent == std::vector<int>({0xfa,0xf8,0x90}),"shared output");
        t.playing = false;
        bus.begin(t,128,48000,true);
        output.pump(100);
        check(sent == std::vector<int>({0xfa,0xf8,0x90,0x80,0xfc}),"pending pulses after Stop");
        bus.play(note);
        output.pump(101);
        mock.endpoint = 0;
        output.scan(config);
        check(sent.back() == 0x90,"unplug");
        mock.endpoint = 2;
        output.scan(config);
        check(sent.back() == 0x80,"recovery on same uid");
        bus.begin(t,128,48000,true);
        bus.play(note);
        output.pump(102);
        bus.silence();
        output.pump(103);
        check(sent.back() == 0x80,"Panic");
        auto n = sent.size();
        output.pump(104,true);
        check(sent.size() == n+16 && sent.back() == 0xbf,"explicit global reset");
        bus.begin(t,128,48000,true);
        bus.play(note);
        output.pump(105);
        check(sent.back() == 0x90,"last attack");
    }
    check(sent.back() == 0x80 && !Mock::Lease::taken,"unload");
}

int main() {
    testDelivery();
    testRouting();
    testTransport();
    ramp();
    for (int bpm : {60,90,120,140,180}) timing(bpm);
}

