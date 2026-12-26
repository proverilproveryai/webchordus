#include "base/source/fstreamer.h"
#include "pluginterfaces/base/funknownimpl.h"
#include "public.sdk/source/common/memorystream.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"

#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/gui/iplugview.h"
#ifdef _WIN32
#include <windows.h>
#endif

#include <algorithm>
#include <array>
#include <iostream>
#include <set>
#include <stdexcept>
#include <string_view>
#include <tuple>

namespace {
using namespace Steinberg;
using namespace Steinberg::Vst;

void check(bool passed, const char* message)
{
    if (!passed) throw std::runtime_error(message);
}

class EndpointReceiver final : public U::Implements<U::Directly<IConnectionPoint>> {
public:
    std::string url;
    tresult PLUGIN_API connect(IConnectionPoint*) override { return kResultOk; }
    tresult PLUGIN_API disconnect(IConnectionPoint*) override { return kResultOk; }
    tresult PLUGIN_API notify(IMessage* message) override {
        const void* bytes = nullptr;
        uint32 size = 0;
        if (message->getAttributes()->getBinary("url", bytes, size) != kResultOk || !bytes) return kResultFalse;
        url.assign(static_cast<const char*>(bytes), size);
        return kResultOk;
    }
};

class Host {
public:
    static constexpr int32 maxFrames = 512;
    static constexpr double sampleRate = 48000;

    explicit Host(const std::string& path)
    {
        std::string error;
        module = VST3::Hosting::Module::create(path, error);
        if (!module) throw std::runtime_error(error);
        const auto& factory = module->getFactory();
        const auto classes = factory.classInfos();
        const auto instrument = std::find_if(classes.begin(), classes.end(), [](const auto& info) {
            return info.category() == kVstAudioEffectClass;
        });
        check(instrument != classes.end(), "Missing audio processor class");
        component = factory.createInstance<IComponent>(instrument->ID());
        check(component && component->initialize(&application) == kResultOk, "Cannot initialize processor");
        processor = U::cast<IAudioProcessor>(component);
        check(static_cast<bool>(processor), "Missing processor interface");

        BusInfo bus{};
        check(component->getBusCount(kEvent, kOutput) == 1, "Expected one event output bus");
        check(component->getBusInfo(kEvent, kOutput, 0, bus) == kResultOk && bus.channelCount == 16,
            "Expected 16 output channels");
        check(component->activateBus(kEvent, kOutput, 0, true) == kResultOk, "Cannot activate notes");
        check(component->activateBus(kAudio, kOutput, 0, true) == kResultOk, "Cannot activate stereo output");
        ProcessSetup setup{kRealtime, kSample32, maxFrames, sampleRate};
        check(processor->setupProcessing(setup) == kResultOk, "Cannot set up processing");
        check(component->setActive(true) == kResultOk, "Cannot activate processor");
        check(processor->setProcessing(true) == kResultOk, "Cannot start processor");
    }

    ~Host()
    {
        processor->setProcessing(false);
        component->setActive(false);
        component->terminate();
    }

    void block(double beat, double bpm, bool playing, int32 frames = maxFrames,
        bool outputAvailable = true, bool cycle = false)
    {
        events.clear();
        ProcessContext context{};
        context.state = ProcessContext::kProjectTimeMusicValid | ProcessContext::kTempoValid;
        if (playing) context.state |= ProcessContext::kPlaying;
        context.sampleRate = sampleRate;
        context.projectTimeMusic = beat;
        context.tempo = bpm;
        if (cycle) {
            context.state |= ProcessContext::kCycleActive | ProcessContext::kCycleValid;
            context.cycleStartMusic = 0;
            context.cycleEndMusic = 0.5;
        }
        left.fill(1);
        right.fill(1);
        Sample32* channels[]{left.data(), right.data()};
        AudioBusBuffers audio;
        audio.numChannels = 2;
        audio.channelBuffers32 = channels;
        ProcessData data;
        data.numSamples = frames;
        data.numOutputs = 1;
        data.outputs = &audio;
        data.outputEvents = outputAvailable ? &events : nullptr;
        data.processContext = &context;
        check(processor->process(data) == kResultOk, "Processor rejected block");
        check(audio.silenceFlags == 3, "Stereo output lacks silence flags");
        for (int32 frame = 0; frame < frames; ++frame) {
            check(left[frame] == 0 && right[frame] == 0, "Stereo output was not silent");
        }
        for (int32 index = 0; index < events.getEventCount(); ++index) {
            Event event{};
            check(events.getEvent(index, event) == kResultOk && event.busIndex == 0 &&
                event.sampleOffset >= 0 && event.sampleOffset < frames, "Invalid outgoing event");
            if (event.type == Event::kNoteOnEvent) {
                const auto& note = event.noteOn;
                check(held.emplace(note.channel, note.pitch, note.noteId).second, "Repeated Note On");
                attacks.emplace(note.channel, note.pitch);
            } else {
                check(event.type == Event::kNoteOffEvent, "Unexpected event type");
                const auto& note = event.noteOff;
                check(held.erase({note.channel, note.pitch, note.noteId}) == 1, "Unmatched Note Off");
            }
        }
    }

    void span(double begin, double end, double bpm)
    {
        const auto beatsPerFrame = bpm / (60 * sampleRate);
        for (auto frame = 0; begin + frame * beatsPerFrame < end; frame += maxFrames) {
            block(begin + frame * beatsPerFrame, bpm, true);
        }
    }

    void bridgeTest(bool editor)
    {
        auto receiver = owned(new EndpointReceiver);
        auto point = U::cast<IConnectionPoint>(component);
        check(point && point->connect(receiver) == kResultOk, "Cannot connect to processor");
        HostMessage message;
        message.setMessageID("webchordus.endpoint");
        check(point->notify(&message) == kResultOk && (receiver->url.find("http://localhost:") == 0 || receiver->url.find("http://127.0.0.1:") == 0),
              "Cannot start the native bridge");
        point->disconnect(receiver);
#ifdef _WIN32
        if (editor) {
            const auto classes = module->getFactory().classInfos();
            auto it = std::find_if(classes.begin(), classes.end(), [](const auto& c) {
                return c.category() == kVstComponentControllerClass;
            });
            check(it != classes.end(), "Controller missing");
            auto controller = module->getFactory().createInstance<IEditController>(it->ID());
            check(controller && controller->initialize(&application) == kResultOk, "Cannot initialize controller");
            auto peer = U::cast<IConnectionPoint>(controller);
            check(peer && peer->connect(point) == kResultOk && point->connect(peer) == kResultOk, "Controller connection failed");
            auto view = owned(controller->createView(ViewType::kEditor));
            auto parent = CreateWindowW(L"STATIC", L"", WS_POPUP, 0, 0, 1130, 715, nullptr, nullptr, nullptr, nullptr);
            check(parent && view && view->attached(parent, kPlatformTypeHWND) == kResultOk, "Cannot attach HWND");
            ViewRect size{0, 0, 844, 390};
            check(view->checkSizeConstraint(&size) == kResultTrue && size.getHeight() == 420 &&
                  view->onSize(&size) == kResultTrue, "Wrong editor constraints");
            auto pump = [](DWORD ms) {
                auto end = GetTickCount64() + ms;
                while (GetTickCount64() < end) {
                    MSG msg{};
                    while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                    Sleep(5);
                }
            };
            pump(5000);
            std::cout << receiver->url << std::endl;
            pump(4000);
            view->removed();
            view = nullptr;
            DestroyWindow(parent);
            peer->disconnect(point);
            point->disconnect(peer);
            controller->terminate();
            return;
        }
#endif
        std::cout << receiver->url << std::endl;
        std::string command;
        while (std::getline(std::cin, command) && command == "block") {
            block(0, 120, false);
            std::cout << held.size();
            for (const auto& [channel, note, id] : held) std::cout << " " << channel + 1 << "/" << note;
            std::cout << std::endl;
        }
    }

    IComponent& stateComponent() { return *component; }

    std::set<std::tuple<int16, int16, int32>> held;
    std::set<std::pair<int16, int16>> attacks;
    EventList events;

private:
    HostApplication application;
    VST3::Hosting::Module::Ptr module;
    IPtr<IComponent> component;
    IPtr<IAudioProcessor> processor;
    std::array<Sample32, maxFrames> left{};
    std::array<Sample32, maxFrames> right{};
};

void testProductState(const char* path)
{
    Host host(path);
    auto& component = host.stateComponent();
    const std::string digest(64, 'a');
    const auto verify = [&](std::array<int32, 3> expected, bool paired) {
        MemoryStream saved;
        check(component.getState(&saved) == kResultOk && saved.seek(0, IBStream::kIBSeekSet, nullptr) == kResultOk,
            "Could not read saved VST3 state");
        IBStreamer io(&saved, kLittleEndian);
        int32 version, upper, lower, lan, length, mode, padboard;
        check(io.readInt32(version) && version == 3 && io.readInt32(upper) && io.readInt32(lower) &&
            io.readInt32(lan) && lan == 0 && io.readInt32(length) && length == (paired ? 64 : 0),
            "Unexpected VST3 state header");
        if (paired) {
            std::string savedDigest(64, '\0');
            check(io.readRaw(savedDigest.data(), length) == length && savedDigest == digest, "Pairing did not survive state restore");
        }
        check(io.readInt32(mode) && io.readInt32(padboard) &&
            std::array<int32, 3>{upper, lower, padboard} == expected, "Wrong restored MIDI channels");
    };
    const auto restore = [&](int32 version, int32 upper, int32 lower, int32 padboard, bool valid = true, int slots = 19) {
        MemoryStream saved;
        IBStreamer io(&saved, kLittleEndian);
        check(io.writeInt32(version) && io.writeInt32(upper) && io.writeInt32(lower) &&
            io.writeInt32(0) && io.writeInt32(64) && io.writeRaw(digest.data(), 64) == 64 &&
            (version == 1 || io.writeInt32(0)) && (version < 3 || io.writeInt32(padboard)), "Could not write VST3 settings");
        if (version == 4) {
            for (int i = 0; i < slots; ++i)
                check(io.writeInt32(-42 - i) && io.writeInt32(i < 3 ? 2 : 3), "Could not write v4 settings");
        }
        check(saved.seek(0, IBStream::kIBSeekSet, nullptr) == kResultOk, "Could not prepare VST3 state");
        check((component.setState(&saved) == kResultOk) == valid, "Unexpected result restoring VST3 state");
    };

    verify({1, 2, 0}, false);
    restore(4, 8, 9, 10);
    verify({8, 9, 10}, true);
    restore(4, 3, 4, 5, false, 18);
    verify({8, 9, 10}, true);
    restore(1, 0, 1, 0);
    verify({0, 1, 0}, true);
    restore(2, 7, 9, 0);
    verify({7, 9, 0}, true);
    restore(3, 5, 6, 15);
    verify({5, 6, 15}, true);
    restore(3, 1, 2, 16, false);
    verify({5, 6, 15}, true);
}
}

int main(int argc, char** argv)
{
    try {
        if (argc == 3 && (std::string_view(argv[1]) == "--bridge" || std::string_view(argv[1]) == "--editor")) {
            Host(argv[2]).bridgeTest(std::string_view(argv[1]) == "--editor");
            return 0;
        }
        if (argc == 3 && std::string_view(argv[1]) == "--state") {
            testProductState(argv[2]);
            std::cout << "VST3 default channels and migration of saved state verified.\n";
            return 0;
        }
        check(argc == 2, "Pass the Probe VST3 bundle path");
        Host host(argv[1]);
        host.span(0, 1.25, 120);
        check(host.attacks == decltype(host.attacks){{0, 60}, {0, 64}, {1, 64}, {1, 72}},
            "First phrase did not preserve channels");
        check(host.held.size() == 3, "Equal pitches on different channels did not overlap");

        host.block(1.25, 120, false, Host::maxFrames, false);
        check(host.held.size() == 3, "Unexpected output without an event list");
        host.block(1.25, 120, false);
        check(host.held.empty(), "Stop did not release all held notes");
        host.block(1.25, 120, false);
        check(host.events.getEventCount() == 0, "Stop sent duplicate releases");

        host.attacks.clear();
        host.span(4, 5.25, 180);
        check(host.attacks == decltype(host.attacks){{1, 60}, {1, 64}, {0, 64}, {0, 72}},
            "Second phrase did not swap channels");
        host.block(0, 60, true);
        check(host.events.getEventCount() == 5 && host.held.size() == 2,
            "Position jump did not release previous notes and start the next phrase");
        host.block(0, 60, false);
        check(host.held.empty(), "Final stop left notes held");

        const auto beatBeforeEdge = 0.5 - 240.0 / Host::sampleRate;
        host.block(beatBeforeEdge, 60, true, 120);
        const auto beatAtTempoChange = beatBeforeEdge + 120.0 / Host::sampleRate;
        host.block(beatAtTempoChange, 120, true, 120);
        Event attack{};
        check(host.events.getEventCount() == 1 && host.events.getEvent(0, attack) == kResultOk &&
            attack.sampleOffset == 60 && attack.noteOn.pitch == 72, "Tempo change used the wrong sample offset");

        host.block(beatBeforeEdge, 120, true, Host::maxFrames, true, true);
        check(host.events.getEventCount() == 1 && host.held.empty(), "Cycle played an attack past its end");
        host.block(0, 120, true, Host::maxFrames, true, true);
        check(host.events.getEventCount() == 2 && host.held.size() == 2, "Cycle restart missed the first step");
        host.block(0, 120, false);
        check(host.held.empty(), "Cycle stop left notes held");
        std::cout << "VST3 event bus, channels, overlap, stop, seek, tempo and cycle verified.\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
