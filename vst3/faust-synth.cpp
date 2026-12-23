#include "faust-synth.hpp"

#include "faust/dsp/dsp.h"
#include "faust/gui/MapUI.h"
#include "faust/gui/meta.h"
#include "minichord-dsp.hpp"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstevents.h"

#include <array>
#include <cassert>
#include <cmath>

namespace webchordus {
namespace {
constexpr int voicesPerBank = 16;
constexpr int renderChunk = 256;

struct Key {
    bool host = false;
    int channel = 0;
    int note = 0;
    int id = 0;
};

struct Voice {
    Key key;
    float* frequency = nullptr;
    float* level = nullptr;
    float* stamp = nullptr;
    float* gate = nullptr;
    float* cut = nullptr;
    bool held = false;
    unsigned order = 0;
};

class Bank {
public:
    void prepare(int sampleRate, bool harp)
    {
        dsp.init(sampleRate);
        MapUI ui;
        dsp.buildUserInterface(&ui);
        for (int i = 0; i < voicesPerBank; ++i) {
            const auto param = [&ui, i](const char* name) {
                auto* zone = ui.getParamZone(name + std::to_string(i));
                assert(zone);
                return zone;
            };
            voices[i] = {{}, param("frequency"), param("level"), param("stamp"), param("gate"), param("cut")};
            *param("harp") = harp ? 1.f : 0.f;
            *param("attack") = harp ? 0.006f : 0.014f;
            *param("decay") = harp ? 0.18f : 0.24f;
            *param("sustain") = harp ? 0.36f : 0.72f;
            *param("release") = harp ? 0.18f : 0.27f;
        }
    }

    void clear()
    {
        for (auto& voice : voices) {
            voice.held = false;
            voice.order = 0;
            *voice.gate = 0.f;
        }
        dsp.instanceClear();
    }

    void on(Key key, int velocity)
    {
        auto slot = std::min_element(voices.begin(), voices.end(), [](const Voice& left, const Voice& right) {
            if (left.held != right.held) return !left.held;
            return left.order < right.order;
        });
        slot->held = true;
        slot->order = ++order;
        slot->key = key;
        *slot->frequency = 440.f * std::exp2((key.note - 69) / 12.f);
        *slot->level = static_cast<float>(velocity) / 127.f;
        *slot->stamp = *slot->stamp >= 1048575.f ? 0.f : *slot->stamp + 1.f;
        *slot->cut = 0.f;
        *slot->gate = 1.f;
    }

    void off(Key key)
    {
        for (auto& voice : voices) {
            if (!voice.held || key.host != voice.key.host || key.note != voice.key.note) continue;
            if (key.host && key.channel != voice.key.channel) continue;
            if ((!key.host || key.id != -1) && key.id != voice.key.id) continue;
            voice.held = false;
            voice.order = ++order;
            *voice.gate = 0.f;
            return;
        }
    }

    void releasePlayback()
    {
        for (auto& voice : voices) {
            if (!voice.held || !voice.key.host) continue;
            voice.held = false;
            voice.order = ++order;
            *voice.gate = 0.f;
        }
    }

    void render(int frames, float* buffer)
    {
        dsp.compute(frames, nullptr, &buffer);
    }

private:
    MinichordDSP dsp;
    std::array<Voice, voicesPerBank> voices{};
    unsigned order = 0;
};
}

struct FaustSynth::Impl {
    std::array<Bank, 2> banks;
    std::array<OutputNote, 512> generated{};
    std::size_t count = 0;
    std::array<float, renderChunk> upper{};
    std::array<float, renderChunk> lower{};
    bool prepared = false;

    void renderSpan(Steinberg::Vst::ProcessData& data, int from, int to)
    {
        for (int offset = from; offset < to; offset += renderChunk) {
            const int frames = std::min(renderChunk, to - offset);
            banks[0].render(frames, upper.data());
            banks[1].render(frames, lower.data());
            if (!data.numOutputs || !data.outputs[0].channelBuffers32) continue;
            auto& output = data.outputs[0];
            for (int channel = 0; channel < output.numChannels; ++channel) {
                if (!output.channelBuffers32[channel]) continue;
                auto* buffer = output.channelBuffers32[channel] + offset;
                for (int frame = 0; frame < frames; ++frame) {
                    const auto sample = (upper[frame] + lower[frame]) * 0.65f;
                    buffer[frame] = std::clamp(sample, -0.98f, 0.98f);
                }
            }
        }
    }

    void output(const OutputNote& note)
    {
        const Key key{false, note.channel, note.note, note.id};
        auto& bank = banks[note.part];
        if (note.on) bank.on(key, note.velocity);
        else bank.off(key);
    }

    void input(const Steinberg::Vst::Event& event, int upperChannel, int lowerChannel)
    {
        using Steinberg::Vst::Event;
        if (event.type == Event::kNoteOnEvent && event.noteOn.velocity > 0) {
            const auto& note = event.noteOn;
            if (!std::isfinite(note.velocity) || note.pitch < 0 || note.pitch > 127) return;
            const auto velocity = static_cast<int>(std::lround(127 * std::min(note.velocity, 1.f)));
            const Key key{true, note.channel, note.pitch, note.noteId};
            if (note.channel == upperChannel) banks[0].on(key, velocity);
            else if (note.channel == lowerChannel) banks[1].on(key, velocity);
        } else if (event.type == Event::kNoteOffEvent || event.type == Event::kNoteOnEvent) {
            const Key key{true,
                event.type == Event::kNoteOffEvent ? event.noteOff.channel : event.noteOn.channel,
                event.type == Event::kNoteOffEvent ? event.noteOff.pitch : event.noteOn.pitch,
                event.type == Event::kNoteOffEvent ? event.noteOff.noteId : event.noteOn.noteId};
            for (auto& bank : banks) bank.off(key);
        }
    }
};

FaustSynth::FaustSynth() : impl(std::make_unique<Impl>()) {}
FaustSynth::~FaustSynth() = default;

void FaustSynth::prepare(double sampleRate)
{
    impl->banks[0].prepare(static_cast<int>(sampleRate), false);
    impl->banks[1].prepare(static_cast<int>(sampleRate), true);
    impl->prepared = true;
}

void FaustSynth::clear()
{
    if (impl->prepared) for (auto& bank : impl->banks) bank.clear();
}

void FaustSynth::releasePlayback()
{
    if (impl->prepared) for (auto& bank : impl->banks) bank.releasePlayback();
}

void FaustSynth::beginBlock() { impl->count = 0; }

void FaustSynth::push(const OutputNote& note)
{
    if (note.part == padboardPart) return;
    if (impl->count < impl->generated.size()) impl->generated[impl->count++] = note;
}

void FaustSynth::render(Steinberg::Vst::ProcessData& data, int upperChannel, int lowerChannel)
{
    using namespace Steinberg::Vst;
    if (!impl->prepared) return;
    if (data.numOutputs) data.outputs[0].silenceFlags = 0;
    const auto hostCount = data.inputEvents ? data.inputEvents->getEventCount() : 0;
    std::size_t index = 0;
    int hostIndex = 0;
    int position = 0;
    while (index < impl->count || hostIndex < hostCount) {
        Event host{};
        const bool hasHost = hostIndex < hostCount;
        if (hasHost && data.inputEvents->getEvent(hostIndex, host) != Steinberg::kResultOk) {
            ++hostIndex;
            continue;
        }
        const bool generated = index < impl->count &&
            (!hasHost || impl->generated[index].offset <= host.sampleOffset);
        const auto next = std::clamp(generated ? impl->generated[index].offset : host.sampleOffset, position, data.numSamples);
        impl->renderSpan(data, position, next);
        position = next;
        if (generated) impl->output(impl->generated[index++]);
        else {
            impl->input(host, upperChannel, lowerChannel);
            ++hostIndex;
        }
    }
    impl->renderSpan(data, position, data.numSamples);
}
}
