#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "public.sdk/source/vst/vstaudioeffect.h"
#include "public.sdk/source/vst/vsteditcontroller.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <optional>
#ifdef __APPLE__
#include <os/log.h>
#else
#include <cstdio>
#endif

namespace {
using namespace Steinberg;
using namespace Steinberg::Vst;

const FUID processorId(0x779CBF85, 0xD97E44F2, 0xA3E0476B, 0x1B6FB173);
const FUID controllerId(0x408AC941, 0x1B4D4706, 0xB03759B4, 0x2BB754BD);

struct PhraseNote {
    int16 part;
    int16 pitch;
};

struct Edge {
    double beat;
    size_t note;
    bool on;
};

constexpr std::array<PhraseNote, 4> phrase{{{0, 60}, {0, 64}, {1, 72}, {1, 64}}};
constexpr std::array<Edge, 8> edges{{
    {0.0, 0, true}, {0.0, 1, true}, {0.5, 2, true}, {0.75, 2, false},
    {1.0, 3, true}, {1.5, 0, false}, {1.5, 1, false}, {2.0, 3, false},
}};
constexpr double phraseBeats = 4;

struct Voice {
    int16 channel = 0;
    int32 id = -1;
};

class Probe final : public AudioEffect {
public:
    Probe() { setControllerClass(controllerId); }

    static FUnknown* create(void*) { return static_cast<IAudioProcessor*>(new Probe); }

    tresult PLUGIN_API initialize(FUnknown* context) override
    {
        const auto result = AudioEffect::initialize(context);
        if (result != kResultOk) return result;
        addAudioOutput(STR16("Stereo Out"), SpeakerArr::kStereo);
        addEventOutput(STR16("Notes"), 16);
        return kResultOk;
    }

    uint32 PLUGIN_API getProcessContextRequirements() override
    {
        return IProcessContextRequirements::kNeedTransportState |
            IProcessContextRequirements::kNeedProjectTimeMusic |
            IProcessContextRequirements::kNeedTempo |
            IProcessContextRequirements::kNeedCycleMusic;
    }

    tresult PLUGIN_API terminate() override
    {
#ifdef __APPLE__
        os_log(OS_LOG_DEFAULT,
#else
        std::fprintf(stderr,
#endif
            "webchordus Probe: blocks=%llu outputEvents=%llu transport=%llu playing=%llu contextFlags=0x%x on=(%llu,%llu) off=(%llu,%llu) rejected=%llu",
            blocks, outputBlocks, transportBlocks, playingBlocks, contextFlags, noteOns[0],
            noteOns[1], noteOffs[0], noteOffs[1], rejectedEvents);
        return AudioEffect::terminate();
    }

    tresult PLUGIN_API setProcessing(TBool processing) override
    {
        if (!processing) expectedBeat = {};
        return kResultOk;
    }

    tresult PLUGIN_API process(ProcessData& data) override
    {
        silence(data);
        if (data.numSamples <= 0) return kResultOk;
        ++blocks;
        if (data.outputEvents) ++outputBlocks;

        const auto* context = data.processContext;
        if (context) contextFlags |= context->state;
        if (!hasPosition(context)) {
            release(data.outputEvents, 0);
            expectedBeat = {};
            return kResultOk;
        }
        ++transportBlocks;
        const auto start = context->projectTimeMusic;
        if (!(context->state & ProcessContext::kPlaying)) {
            release(data.outputEvents, start);
            expectedBeat = {};
            return kResultOk;
        }
        ++playingBlocks;
        const auto beatsPerFrame = context->tempo / (60 * context->sampleRate);
        const auto end = start + data.numSamples * beatsPerFrame;
        const auto halfFrame = beatsPerFrame / 2;
        if (!data.outputEvents || !expectedBeat || std::abs(start - *expectedBeat) > 2 * beatsPerFrame ||
            hasPendingRelease) {
            release(data.outputEvents, start);
        }
        expectedBeat = end;
        if (!data.outputEvents || hasPendingRelease) return kResultOk;

        auto limit = end - halfFrame;
        constexpr auto cycleFlags = ProcessContext::kCycleActive | ProcessContext::kCycleValid;
        if ((context->state & cycleFlags) == cycleFlags &&
            start >= context->cycleStartMusic && start < context->cycleEndMusic) {
            limit = std::min(limit, context->cycleEndMusic);
        }
        for (auto bar = std::floor((start - halfFrame) / phraseBeats) * phraseBeats;
             bar < limit; bar += phraseBeats) {
            const auto swap = std::abs(std::fmod(bar / phraseBeats, 2.0)) == 1;
            for (const auto& edge : edges) {
                const auto beat = bar + edge.beat;
                if (beat < start - halfFrame || beat >= limit) continue;
                const auto offset = std::clamp<int32>(
                    static_cast<int32>(std::llround((beat - start) / beatsPerFrame)),
                    0, data.numSamples - 1);
                if (edge.on) {
                    if (voices[edge.note].id != -1) continue;
                    const auto channel = static_cast<int16>(phrase[edge.note].part ^ swap);
                    const Voice voice{channel, nextId};
                    nextId = nextId == kNoteIDUserRangeUpperBound ? kNoteIDUserRangeLowerBound : nextId + 1;
                    if (send(*data.outputEvents, edge.note, voice, offset, beat, true)) {
                        voices[edge.note] = voice;
                    }
                } else if (!releaseNote(data.outputEvents, edge.note, offset, beat)) {
                    hasPendingRelease = true;
                    return kResultOk;
                }
            }
        }
        return kResultOk;
    }

private:
    static bool hasPosition(const ProcessContext* context)
    {
        constexpr auto timing = ProcessContext::kProjectTimeMusicValid | ProcessContext::kTempoValid;
        return context && (context->state & timing) == timing &&
            std::isfinite(context->projectTimeMusic) && std::abs(context->projectTimeMusic) < 1e9 &&
            std::isfinite(context->tempo) && context->tempo > 0 && context->tempo <= 1000 &&
            std::isfinite(context->sampleRate) && context->sampleRate >= 1000;
    }

    static void silence(ProcessData& data)
    {
        for (int32 bus = 0; bus < data.numOutputs; ++bus) {
            auto& output = data.outputs[bus];
            output.silenceFlags = 0;
            for (int32 channel = 0; channel < output.numChannels; ++channel) {
                output.silenceFlags |= uint64{1} << channel;
                if (data.numSamples > 0 && output.channelBuffers32 && output.channelBuffers32[channel]) {
                    std::fill_n(output.channelBuffers32[channel], data.numSamples, 0.0f);
                }
            }
        }
    }

    bool send(IEventList& list, size_t index, Voice voice, int32 offset, double beat, bool on)
    {
        Event event{};
        event.sampleOffset = offset;
        event.ppqPosition = beat;
        if (on) {
            event.type = Event::kNoteOnEvent;
            event.noteOn.channel = voice.channel;
            event.noteOn.pitch = phrase[index].pitch;
            event.noteOn.velocity = 0.8f;
            event.noteOn.noteId = voice.id;
        } else {
            event.type = Event::kNoteOffEvent;
            event.noteOff.channel = voice.channel;
            event.noteOff.pitch = phrase[index].pitch;
            event.noteOff.noteId = voice.id;
        }
        if (list.addEvent(event) != kResultOk) {
            ++rejectedEvents;
            return false;
        }
        ++(on ? noteOns : noteOffs)[voice.channel];
        return true;
    }

    bool releaseNote(IEventList* list, size_t index, int32 offset, double beat)
    {
        auto& voice = voices[index];
        if (voice.id == -1) return true;
        if (!list || !send(*list, index, voice, offset, beat, false)) return false;
        voice = {};
        return true;
    }

    void release(IEventList* list, double beat)
    {
        hasPendingRelease = false;
        for (size_t index = 0; index < voices.size(); ++index) {
            if (!releaseNote(list, index, 0, beat)) hasPendingRelease = true;
        }
    }

    std::array<Voice, phrase.size()> voices{};
    std::optional<double> expectedBeat;
    int32 nextId = kNoteIDUserRangeLowerBound;
    bool hasPendingRelease = false;
    unsigned long long blocks = 0;
    unsigned long long outputBlocks = 0;
    unsigned long long transportBlocks = 0;
    unsigned long long playingBlocks = 0;
    uint32 contextFlags = 0;
    std::array<unsigned long long, 2> noteOns{};
    std::array<unsigned long long, 2> noteOffs{};
    unsigned long long rejectedEvents = 0;
};

FUnknown* createController(void*)
{
    return static_cast<IEditController*>(new EditController);
}
}

BEGIN_FACTORY_DEF("webchordus", "https://github.com/proverilproveryai/webchordus", "")

DEF_CLASS2(INLINE_UID_FROM_FUID(processorId), PClassInfo::kManyInstances, kVstAudioEffectClass,
    "webchordus Probe", Vst::kDistributable, "Instrument|Synth", "0.1.0", kVstVersionString, Probe::create)

DEF_CLASS2(INLINE_UID_FROM_FUID(controllerId), PClassInfo::kManyInstances, kVstComponentControllerClass,
    "webchordus Probe Controller", 0, "", "0.1.0", kVstVersionString, createController)

END_FACTORY
