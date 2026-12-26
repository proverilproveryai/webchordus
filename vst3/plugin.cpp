#include "bridge.hpp"
#include "editor.hpp"
#include "faust-synth.hpp"
#include "base/source/fstreamer.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmessage.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "public.sdk/source/vst/vstaudioeffect.h"
#include "public.sdk/source/vst/vsteditcontroller.h"

#include <CoreFoundation/CoreFoundation.h>
#include <chrono>
#include <cstring>

extern CFBundleRef ghInst; // Bundle received from the host by the SDK macOS entry point.

namespace {
using namespace Steinberg;
using namespace Steinberg::Vst;
using namespace webchordus;

const FUID processorId(0x1B7B098E, 0x9766466D, 0x8B469A46, 0x96E32921);
const FUID controllerId(0xC95502BA, 0xC11B476D, 0xBFB66DCB, 0x0561A327);
constexpr char endpointMessage[] = "webchordus.endpoint";

std::filesystem::path webAssets()
{
    const auto bundle = ghInst;
    if (!bundle) return {};
    const auto url = CFBundleCopyResourcesDirectoryURL(bundle);
    if (!url) return {};
    std::array<UInt8, 4096> path{};
    const auto valid = CFURLGetFileSystemRepresentation(url, true, path.data(), path.size());
    CFRelease(url);
    return valid ? std::filesystem::path(reinterpret_cast<const char*>(path.data())) / "web" : std::filesystem::path{};
}

Transport snapshot(const ProcessContext* context)
{
    Transport result;
    using namespace std::chrono;
    result.time = duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
#ifdef WEBCHORDUS_ARP_TRACE
    if (context) result.contextFlags = context->state;
#endif
    constexpr auto required = ProcessContext::kProjectTimeMusicValid | ProcessContext::kTempoValid;
    if (!context || (context->state & required) != required ||
        !std::isfinite(context->projectTimeMusic) || std::abs(context->projectTimeMusic) >= 1e9 ||
        !std::isfinite(context->tempo) ||
        context->tempo <= 0 || !std::isfinite(context->sampleRate) || context->sampleRate < 1000) return result;
    result.valid = true;
    result.playing = (context->state & ProcessContext::kPlaying) != 0;
#ifdef WEBCHORDUS_ARP_TRACE
    result.recording = (context->state & ProcessContext::kRecording) != 0;
#endif
    result.beat = context->projectTimeMusic;
    result.sample = context->projectTimeSamples;
    result.hasSample = true;
    result.tempo = context->tempo;
    result.beatPerFrame = result.tempo / (60 * context->sampleRate);
    constexpr auto cycle = ProcessContext::kCycleActive | ProcessContext::kCycleValid;
    if ((context->state & cycle) == cycle && std::isfinite(context->cycleStartMusic) &&
        std::isfinite(context->cycleEndMusic) && context->cycleEndMusic > context->cycleStartMusic) {
        result.loopStart = context->cycleStartMusic;
        result.loopEnd = context->cycleEndMusic;
    }
    constexpr auto meter = ProcessContext::kBarPositionValid | ProcessContext::kTimeSigValid;
    if ((context->state & meter) == meter && std::isfinite(context->barPositionMusic) &&
        context->timeSigNumerator > 0 && context->timeSigDenominator > 0) {
        result.numerator = context->timeSigNumerator;
        result.denominator = context->timeSigDenominator;
        result.barStart = context->barPositionMusic;
    }
    return result;
}

class Processor final : public AudioEffect {
public:
    Processor() : bridge(performance) { setControllerClass(controllerId); }

    static FUnknown* create(void*) { return static_cast<IAudioProcessor*>(new Processor); }

    tresult PLUGIN_API initialize(FUnknown* context) override
    {
        const auto result = AudioEffect::initialize(context);
        if (result != kResultOk) return result;
        addAudioOutput(STR16("Stereo Out"), SpeakerArr::kStereo);
        addEventInput(STR16("Playback notes"), 16);
        addEventOutput(STR16("Notes"), 16);
        return kResultOk;
    }

    uint32 PLUGIN_API getProcessContextRequirements() override
    {
        return IProcessContextRequirements::kNeedTransportState | IProcessContextRequirements::kNeedProjectTimeMusic |
            IProcessContextRequirements::kNeedTempo | IProcessContextRequirements::kNeedCycleMusic |
            IProcessContextRequirements::kNeedBarPositionMusic | IProcessContextRequirements::kNeedTimeSignature;
    }

#ifdef WEBCHORDUS_NATIVE_FAUST
    tresult PLUGIN_API setupProcessing(ProcessSetup& setup) override
    {
        const auto result = AudioEffect::setupProcessing(setup);
        if (result == kResultOk && setup.sampleRate >= 1000 && std::isfinite(setup.sampleRate))
            synth.prepare(setup.sampleRate);
        return result;
    }

    uint32 PLUGIN_API getTailSamples() override { return static_cast<uint32>(processSetup.sampleRate * 0.3); }
#endif

    tresult PLUGIN_API setProcessing(TBool processing) override
    {
        if (!processing) performance.flush();
#ifdef WEBCHORDUS_ARP_TRACE
        if (!processing) processingStops.fetch_add(1, std::memory_order_relaxed);
#endif
#ifdef WEBCHORDUS_NATIVE_FAUST
        if (!processing) resetAudio.store(true);
#endif
        return kResultOk;
    }

    tresult PLUGIN_API setActive(TBool state) override
    {
        if (!state) performance.flush();
#ifdef WEBCHORDUS_NATIVE_FAUST
        if (!state) resetAudio.store(true);
#endif
        return AudioEffect::setActive(state);
    }

    tresult PLUGIN_API getState(IBStream* stream) override
    {
        if (!stream) return kInvalidArgument;
        IBStreamer io(stream, kLittleEndian);
        const auto config = bridge.settings();
        return io.writeInt32(3) && io.writeInt32(config.channels[0]) && io.writeInt32(config.channels[1]) &&
            io.writeInt32(config.lanEnabled ? 1 : 0) && io.writeInt32(static_cast<int32>(config.pairedDigest.size())) &&
            (config.pairedDigest.empty() || io.writeRaw(config.pairedDigest.data(), 64) == 64) &&
            io.writeInt32(config.outputMode) && io.writeInt32(config.channels[padboardPart]) ? kResultOk : kResultFalse;
    }

    tresult PLUGIN_API setState(IBStream* stream) override
    {
        if (!stream) return kInvalidArgument;
        IBStreamer io(stream, kLittleEndian);
        int32 version, upper, lower, lan, length;
        if (!io.readInt32(version) || version < 1 || version > 4 || !io.readInt32(upper) || !io.readInt32(lower) ||
            !io.readInt32(lan) || !io.readInt32(length) || upper < 0 || upper > 15 || lower < 0 || lower > 15 ||
            (lan != 0 && lan != 1) || (length != 0 && length != 64)) return kResultFalse;
        Settings config;
        config.channels[0] = upper;
        config.channels[1] = lower;
        config.lanEnabled = lan == 1;
        if (length) {
            config.pairedDigest.resize(64);
            if (io.readRaw(config.pairedDigest.data(), 64) != 64 ||
                config.pairedDigest.find_first_not_of("0123456789abcdef") != std::string::npos) return kResultFalse;
        }
        if (version >= 2 && (!io.readInt32(config.outputMode) || config.outputMode < 0 || config.outputMode > 2))
            return kResultFalse;
        if (version >= 3 && (!io.readInt32(config.channels[padboardPart]) ||
            config.channels[padboardPart] < 0 || config.channels[padboardPart] > 15)) return kResultFalse;
        // v4 appended three destinations and sixteen sync slots to the v3 state.
        // Consume them before restoring, without retaining any device settings.
        if (version == 4) {
            int32 syncIds[16]{};
            for (int i = 0; i < 19; ++i) {
                int32 uid, flags;
                if (!io.readInt32(uid) || !io.readInt32(flags) || flags < 0 || flags > 3 ||
                    (!uid && (i < 3 ? (flags & 2) : flags))) return kResultFalse;
                if (i >= 3 && uid) {
                    for (auto previous : syncIds)
                        if (previous == uid) return kResultFalse;
                    syncIds[i - 3] = uid;
                }
            }
        }
        bridge.restore(config);
        if (config.lanEnabled) bridge.open(webAssets());
        return kResultOk;
    }

    tresult PLUGIN_API notify(IMessage* message) override
    {
        if (!message || std::strcmp(message->getMessageID(), endpointMessage)) return AudioEffect::notify(message);
        const auto address = bridge.open(webAssets());
        auto reply = owned(allocateMessage());
        if (!reply) return kResultFalse;
        reply->setMessageID(endpointMessage);
        const auto result = address.empty() ? std::string("!") : address;
        reply->getAttributes()->setBinary("url", result.data(), static_cast<uint32>(result.size()));
        return sendMessage(reply);
    }

    tresult PLUGIN_API process(ProcessData& data) override
    {
        for (int32 bus = 0; bus < data.numOutputs; ++bus) {
            auto& output = data.outputs[bus];
            output.silenceFlags = 0;
            for (int32 channel = 0; channel < output.numChannels; ++channel) {
                output.silenceFlags |= uint64{1} << channel;
                if (data.numSamples > 0 && output.channelBuffers32 && output.channelBuffers32[channel])
                    std::fill_n(output.channelBuffers32[channel], data.numSamples, 0.0f);
            }
        }
        if (data.numSamples <= 0) return kResultOk;
        auto clock = snapshot(data.processContext);
#ifdef WEBCHORDUS_ARP_TRACE
        clock.processingStops = processingStops.load(std::memory_order_relaxed);
#endif
        const auto mode = performance.getOutputMode();
#ifdef WEBCHORDUS_NATIVE_FAUST
        if (mode != previousMode || resetAudio.exchange(false)) synth.clear();
        if (previouslyPlaying && !clock.playing) synth.releasePlayback();
        previousMode = mode;
        previouslyPlaying = clock.playing;
        synth.beginBlock();
#endif
        performance.process(clock, data.numSamples, [&data, mode](const OutputNote& note) {
            if (!data.outputEvents || (note.on && mode == 2)) return false;
            Event event{};
            event.sampleOffset = note.offset;
            event.ppqPosition = note.beat;
            event.flags = Event::kIsLive;
            if (note.on) {
                event.type = Event::kNoteOnEvent;
                event.noteOn.channel = static_cast<int16>(note.channel);
                event.noteOn.pitch = static_cast<int16>(note.note);
                event.noteOn.velocity = note.velocity / 127.0f;
                event.noteOn.noteId = note.id;
            } else {
                event.type = Event::kNoteOffEvent;
                event.noteOff.channel = static_cast<int16>(note.channel);
                event.noteOff.pitch = static_cast<int16>(note.note);
                event.noteOff.noteId = note.id;
            }
            return data.outputEvents->addEvent(event) == kResultOk;
        }
#ifdef WEBCHORDUS_NATIVE_FAUST
        , [this, mode](const OutputNote& note) {
            if (mode != 0) synth.push(note);
        }
#endif
        );
#ifdef WEBCHORDUS_NATIVE_FAUST
        if (mode != 0) synth.render(data, performance.getChannel(0), performance.getChannel(1));
#endif
        return kResultOk;
    }

private:
    Performance performance;
    Bridge bridge;
#ifdef WEBCHORDUS_ARP_TRACE
    std::atomic<std::uint32_t> processingStops{0};
#endif
#ifdef WEBCHORDUS_NATIVE_FAUST
    FaustSynth synth;
    std::atomic<bool> resetAudio{false};
    int previousMode = 0;
    bool previouslyPlaying = false;
#endif
};

class Controller final : public EditController {
public:
    static FUnknown* create(void*) { return static_cast<IEditController*>(new Controller); }

    IPlugView* PLUGIN_API createView(FIDString name) override
    {
        if (!name || std::strcmp(name, ViewType::kEditor)) return nullptr;
        sendMessageID(endpointMessage);
        return createEditor(endpoint);
    }

    tresult PLUGIN_API notify(IMessage* message) override
    {
        if (!message || std::strcmp(message->getMessageID(), endpointMessage)) return EditController::notify(message);
        const void* bytes = nullptr;
        uint32 size = 0;
        if (message->getAttributes()->getBinary("url", bytes, size) != kResultOk || !bytes || size > 200) return kResultFalse;
        std::lock_guard lock(endpoint->mutex);
        endpoint->url.assign(static_cast<const char*>(bytes), size);
        return kResultOk;
    }

private:
    std::shared_ptr<EditorEndpoint> endpoint = std::make_shared<EditorEndpoint>();
};
}

BEGIN_FACTORY_DEF("webchordus", "https://github.com/proverilproveryai/webchordus", "")

DEF_CLASS2(INLINE_UID_FROM_FUID(processorId), PClassInfo::kManyInstances, kVstAudioEffectClass,
    "webchordus", Vst::kDistributable, "Instrument|Synth", "0.1.0", kVstVersionString, Processor::create)

DEF_CLASS2(INLINE_UID_FROM_FUID(controllerId), PClassInfo::kManyInstances, kVstComponentControllerClass,
    "webchordus Controller", 0, "", "0.1.0", kVstVersionString, Controller::create)

END_FACTORY
