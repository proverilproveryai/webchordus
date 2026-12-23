#pragma once

#include "retrigger.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <limits>

namespace webchordus {

template <typename Item, std::size_t Capacity>
class Queue {
public:
    bool push(const Item& item)
    {
        const auto write = writeIndex.load(std::memory_order_relaxed);
        const auto next = (write + 1) % Capacity;
        if (next == readIndex.load(std::memory_order_acquire)) return false;
        items[write] = item;
        writeIndex.store(next, std::memory_order_release);
        return true;
    }

    bool pop(Item& item)
    {
        const auto read = readIndex.load(std::memory_order_relaxed);
        if (read == writeIndex.load(std::memory_order_acquire)) return false;
        item = items[read];
        readIndex.store((read + 1) % Capacity, std::memory_order_release);
        return true;
    }

private:
    std::array<Item, Capacity> items{};
    std::atomic<std::size_t> writeIndex{0};
    std::atomic<std::size_t> readIndex{0};
};

struct Transport {
    bool valid = false;
    bool playing = false;
#ifdef WEBCHORDUS_ARP_TRACE
    bool recording = false;
    std::uint32_t contextFlags = 0;
    std::uint32_t processingStops = 0;
#endif
    double beat = 0;
    double tempo = 0;
    double beatPerFrame = 0;
    std::int64_t sample = 0;
    bool hasSample = false;
    double loopStart = 0;
    double loopEnd = 0;
    double barStart = 0;
    double time = 0;
    int numerator = 0;
    int denominator = 0;
    std::uint32_t revision = 0;
    std::uint32_t barRevision = 0;
    double loopOffset = 0;
    double boundaryBeat = 0;
    double boundaryTime = 0;
};

inline constexpr int padboardPart = 2;
inline constexpr std::array<int, 3> defaultMidiChannels{1, 2, 0};
inline constexpr int maxPadPitches = 4;

struct Command {
    enum Type { On, Off, Schedule, Cancel, DrumPad, SetRetrigger } type{};
    std::uint32_t id = 0;
    std::uint32_t generation = 0;
    std::uint32_t revision = 0;
    int part = 0;
    int note = 0;
    int velocity = 0;
    double beat = 0;
    double until = 0;
    int channel = 0;
    std::array<std::uint8_t, maxPadPitches> pitches{};
    int pitchCount = 0;
    RetriggerSettings retrigger{};
};

struct OutputNote {
    bool on;
    int part;
    int channel;
    int note;
    int velocity;
    int id;
    int offset;
    double beat = 0;
};

struct ArpProgram {
    enum Direction { Ordered, Random, Walk };
    static constexpr std::array<double, 4> divisions{1.0, 0.5, 0.25, 1.0 / 3.0};
    std::array<std::uint8_t, 72> pitches{};
    std::uint32_t generation = 0;
    int count = 0;
    int division = 1;
    int gate = 50;
    int velocity = 100;
    Direction direction = Ordered;
    bool hold = false;

    bool samePattern(const ArpProgram& other) const
    {
        return count == other.count && division == other.division && gate == other.gate &&
            velocity == other.velocity && direction == other.direction && pitches == other.pitches;
    }
};

struct ArpEvent {
    std::uint32_t generation;
    std::uint32_t key;
    std::int64_t index;
    int note;
    int division;
    int velocity;
    bool on;
};

#ifdef WEBCHORDUS_ARP_TRACE
struct ArpTrace {
    Transport clock;
    int frames = 0;
    int pitches = 0;
    double gridBeat = 0;
    std::uint32_t generation = 0;
    int blockOffset = 0;
    bool wrap = false;
    bool ppqJump = false;
    bool sampleJump = false;
    const char* reason = "continuous";
    double targetBeat = 0;
    double eventBeat = 0;
    int offset = -1;
    int channel = -1;
    int noteId = -1;
    bool on = false;
    bool attempted = false;
    bool sent = false;
};
#endif

class Performance {
public:
    Performance()
        : prng(static_cast<std::uint32_t>(std::chrono::steady_clock::now().time_since_epoch().count()) | 1u)
    {
    }

    // The bridge serializes command producers. The audio thread owns all voices.
    bool submit(Command command)
    {
        command.generation = generation.load(std::memory_order_acquire);
        command.channel = getChannel(command.part);
        if (commands.push(command)) return true;
        flush();
        return false;
    }

    bool submitArp(ArpProgram program)
    {
        program.generation = currentGeneration();
        if (arpCommands.push(program)) return true;
        flush();
        return false;
    }

    bool readArpEvent(ArpEvent& event) { return arpEvents.pop(event); }
#ifdef WEBCHORDUS_ARP_TRACE
    bool readArpTrace(ArpTrace& trace) { return arpTraces.pop(trace); }
#endif
    std::uint32_t currentGeneration() const { return generation.load(std::memory_order_acquire); }

    void flush() { generation.fetch_add(1, std::memory_order_release); }

    bool readTransport(Transport& snapshot) { return snapshots.pop(snapshot); }

    int getChannel(int part) const { return channels[part].load(std::memory_order_acquire); }
    void setChannel(int part, int value) { channels[part].store(value, std::memory_order_release); }

    void setDaw(int part, bool value) { daw[part].store(value); }

    void setOutputMode(int mode)
    {
        if (outputMode.exchange(mode, std::memory_order_acq_rel) != mode) flush();
    }

    int getOutputMode() const { return outputMode.load(std::memory_order_acquire); }

    template <class Send>
    void process(Transport next, int frames, Send&& send)
    {
        process(next, frames, send, [](const OutputNote&) {});
    }

    template <class Send, class Sound>
    void process(Transport next, int frames, Send&& send, Sound&& sound)
    {
        int blockOffset = 0;
        bool splitWrap = false;
        const auto runSegment = [&](int length) {
            const auto atBlockOffset = [&](OutputNote note) {
                note.beat = next.beat + next.beatPerFrame * note.offset;
                note.offset += blockOffset;
                return note;
            };
            const auto sendSegment = [&](const OutputNote& note) { return send(atBlockOffset(note)); };
            const auto soundSegment = [&](const OutputNote& note) { sound(atBlockOffset(note)); };
            processSegment(next, length, blockOffset, splitWrap, sendSegment, soundSegment);
            blockOffset += length;
            processedFrames += length;
        };
        while (blockOffset < frames) {
            const int remaining = frames - blockOffset;
            const double loopLength = next.loopEnd - next.loopStart;
            if (!next.valid || !next.playing || next.beatPerFrame <= 0 ||
                loopLength < next.beatPerFrame || next.beat >= next.loopEnd) break;
            const double framesToEnd = (next.loopEnd - next.beat) / next.beatPerFrame;
            if (framesToEnd >= remaining - 0.5) break;
            const auto beforeWrap = static_cast<int>(std::llround(framesToEnd));
            if (beforeWrap > 0) runSegment(beforeWrap);

            next.beat = next.loopStart;
            // The loop can span tempo changes. The next host callback supplies its actual sample position.
            next.hasSample = false;
            next.sample = 0;
            if (next.tempo > 0) next.time += beforeWrap * next.beatPerFrame * 60000 / next.tempo;
            if (next.numerator > 0 && next.denominator > 0) {
                const double barLength = next.numerator * 4.0 / next.denominator;
                next.barStart += std::floor((next.beat - next.barStart) / barLength) * barLength;
            }
            splitWrap = true;
        }
        if (blockOffset < frames) runSegment(frames - blockOffset);
    }

private:
    template <class Send, class Sound>
    void processSegment(Transport next, int frames, [[maybe_unused]] int blockOffset, bool splitWrap,
                        Send&& send, Sound&& sound)
    {
        const bool start = !clock.playing && next.playing;
        const bool stop = clock.playing && !next.playing;
        const bool ppqJump = std::abs(next.beat - expectedBeat) >
            3 * std::max(clock.beatPerFrame, next.beatPerFrame);
        const bool tempoChanged = std::abs(next.tempo - clock.tempo) > 1e-8;
        const bool hasSamplePosition = clock.hasSample && next.hasSample && (clock.sample != 0 || next.sample != 0);
        const bool sampleJump = hasSamplePosition && std::abs(next.sample - expectedSample) > 1;
        const bool bothPlaying = clock.playing && next.playing;
        const bool loopChanged = clock.loopStart != next.loopStart || clock.loopEnd != next.loopEnd;
        const auto loopLength = next.loopEnd - next.loopStart;
        const bool wrap = splitWrap || (bothPlaying && loopLength > 0 && !loopChanged &&
            next.beat >= next.loopStart && next.beat < next.loopEnd &&
            next.beat <= clock.beat && expectedBeat >= next.loopEnd - 1.5 * clock.beatPerFrame &&
            std::abs(next.beat + loopLength - expectedBeat) < 0.05);
        // Bitwig can update PPQ and the project sample counter one callback apart at a loop return.
        const bool seek = wrap || (bothPlaying &&
            (loopChanged || (ppqJump && (!tempoChanged || !hasSamplePosition || sampleJump))));
        const char* boundary = nullptr;
        if (wrap) boundary = "wrap";
        else if (seek) boundary = "seek";
        else if (start) boundary = "start";
        else if (stop) boundary = "stop";
        else if (!next.valid) boundary = "transportLost";
#ifdef WEBCHORDUS_ARP_TRACE
        if (start || stop || seek || (next.recording && !clock.recording)) {
            traceBlocks = 8;
            traceUntil = next.time + 2000;
        }
#endif
        next.revision = clock.revision + (start || stop || seek);
        next.barRevision = clock.barRevision + (start || (seek && !wrap));
        next.loopOffset = wrap ? clock.loopOffset + loopLength : start || seek ? 0 : clock.loopOffset;
        next.boundaryBeat = start || stop || seek ? next.beat : clock.boundaryBeat;
        next.boundaryTime = start || stop || seek ? next.time : clock.boundaryTime;
        clock = next;
        expectedBeat = clock.beat + frames * clock.beatPerFrame;
        expectedSample = clock.sample + frames;
        snapshots.push(clock);

        if (stop) {
            for (auto& voice : voices) if (voice.used) voice.release = true;
            heldDrums.fill({});
        }
        const auto version = generation.load(std::memory_order_acquire);
#ifdef WEBCHORDUS_ARP_TRACE
        blockTrace = {clock, frames, arpProgram.count, 0, version, blockOffset, wrap, ppqJump, sampleJump};
        if (boundary) blockTrace.reason = boundary;
#endif
        if (version != audioGeneration) {
            for (auto& voice : voices) if (voice.used) voice.release = true;
            audioGeneration = version;
            resetArp(send, sound, "generation");
            arpProgram = {};
            heldDrums.fill({});
        }
        if (boundary) {
            resetArp(send, sound, boundary);
            for (auto& voice : voices) if (voice.used && voice.scheduled) voice.release = true;
            lastRetriggerBeat = -std::numeric_limits<double>::infinity();
            if (start && retrigger.enabled) {
                for (const auto& drum : heldDrums) {
                    if (drum.command.id) releaseKey(drum.command.id, false, send, sound);
                }
            }
        }
        const int drumChannel = getChannel(padboardPart);
        for (auto& drum : heldDrums) {
            if (drum.command.id && drum.command.channel != drumChannel) drum = {};
        }
        for (auto& voice : voices) {
            if (voice.used && (voice.release || voice.channel != getChannel(voice.part))) finish(voice, 0, send, sound);
        }

        if (arpVoice.used && (arpVoice.release || arpVoice.channel != getChannel(1))) {
            finish(arpVoice, 0, send, sound, arpVoice.release ? "retry" : "channel");
        }
        ArpProgram update;
        ArpProgram latest = arpProgram;
        for (int i = 0; i < 32 && arpCommands.pop(update); ++i) {
            if (update.generation == audioGeneration) latest = update;
        }
        // The next Start can arrive before the browser receives Stop.
        if (stop && (!latest.hold || !clock.valid)) latest = {};
        if (!latest.samePattern(arpProgram)) resetArp(send, sound, "program");
        arpProgram = latest;

        const auto initialRetrigger = retrigger;
        Command command;
        for (int i = 0; i < 512 && commands.pop(command); ++i) {
            if (command.type == Command::SetRetrigger) {
                // A profile belongs to the instance and survives a voice flush or an owner change.
                retrigger = command.retrigger;
                continue;
            }
            if (stop || command.generation != audioGeneration) continue;
            if (command.type == Command::Off || command.type == Command::Cancel) {
                for (auto& drum : heldDrums) {
                    if (drum.command.id == command.id) drum = {};
                }
                releaseKey(command.id, command.type == Command::Off, send, sound);
                continue;
            }
            if (command.channel != getChannel(command.part)) continue;
            if (command.type == Command::Schedule &&
                (!clock.playing || clock.revision != command.revision || command.until <= clock.beat)) continue;
            if (command.type == Command::DrumPad) {
                auto& drum = heldDrums[command.pitches[0]];
                if (drum.command.id) releaseKey(drum.command.id, false, send, sound);
                drum = {command, processedFrames};
                if (retrigger.enabled && clock.playing && clock.valid) continue;
            }
            if (command.type == Command::On) releaseKey(command.id, false, send, sound);
            startVoices(command, send, sound);
        }

        const auto division = ArpProgram::divisions[arpProgram.division];
        // Include one extra rounded sample at Start and at a confirmed loop return.
        const auto lookbackFrames = start || wrap ? 1.5 : 0.5;
        auto firstBeat = clock.beat - clock.beatPerFrame * lookbackFrames;
        if (wrap) firstBeat = std::max(firstBeat, clock.loopStart - 0.5 * clock.beatPerFrame);
        const auto firstInBlock = static_cast<std::int64_t>(std::ceil(firstBeat / division));
#ifdef WEBCHORDUS_ARP_TRACE
        blockTrace.pitches = arpProgram.count;
        blockTrace.gridBeat = firstInBlock * division;
        if (traceBlocks > 0) {
            arpTraces.push(blockTrace);
            --traceBlocks;
        }
#endif
        if (!clock.playing || clock.beatPerFrame <= 0) {
            for (std::size_t i = 0; i < 2 * voices.size(); ++i) {
                Voice* due = nullptr;
                int offset = frames;
                for (auto& voice : voices) {
                    const auto edge = manualOffset(voice, frames);
                    if (edge < offset || (edge == offset && due && voice.sounding && !due->sounding)) {
                        due = &voice;
                        offset = edge;
                    }
                }
                if (!due) break;
                if (due->sounding) finish(*due, offset, send, sound);
                else attack(*due, offset, send, sound);
            }
            return;
        }
        const auto end = clock.beat + (frames - 0.5) * clock.beatPerFrame;
        const auto limit = clock.loopEnd > clock.loopStart && clock.beat >= clock.loopStart &&
            clock.beat < clock.loopEnd ? std::min(end, clock.loopEnd) : end;
        const double barLength = clock.numerator > 0 && clock.denominator > 0
            ? clock.numerator * 4.0 / clock.denominator : 4;
        const double barStart = clock.numerator > 0 && clock.denominator > 0 ? clock.barStart : 0;
        const bool rhythmChanged = retrigger.rhythm != initialRetrigger.rhythm ||
            retrigger.enabled != initialRetrigger.enabled;
        const double firstHitBeat = rhythmChanged && !wrap && !start ? std::max(firstBeat, clock.beat - 1e-9) : firstBeat;
        const bool hasDrums = retrigger.enabled && std::any_of(heldDrums.begin(), heldDrums.end(),
            [](const HeldDrum& drum) { return drum.command.id != 0; });
        auto hit = hasDrums
            ? nextRetriggerHit(retrigger.rhythm, std::max(firstHitBeat, lastRetriggerBeat + 1e-6), barStart, barLength)
            : RetriggerHit{limit, 0};
        if (!arpStarted) nextArpStep = firstInBlock;
        else nextArpStep = std::max(nextArpStep, firstInBlock);
        for (std::size_t i = 0; i < 2 * voices.size() + 128; ++i) {
            Voice* due = nullptr;
            double beat = limit;
            const auto consider = [&](Voice& voice) {
                if (!voice.used || voice.release) return;
                const auto manual = manualOffset(voice, frames);
                if (manual == frames && !voice.scheduled) return;
                const auto edge = manual < frames ? clock.beat + clock.beatPerFrame * manual
                    : voice.sounding ? voice.until : voice.beat;
                if (edge < beat || (edge == beat && due && voice.sounding && !due->sounding)) {
                    due = &voice;
                    beat = edge;
                }
            };
            for (auto& voice : voices) consider(voice);
            consider(arpVoice);
            const auto arpBeat = nextArpStep * division;
            if (hit.beat < beat && (arpProgram.count == 0 || arpVoice.used || hit.beat <= arpBeat)) {
                const auto canStrike = [&](const HeldDrum& drum) {
                    return drum.command.id && (drum.armedFrame != processedFrames || hit.beat >= clock.beat - 1e-9);
                };
                // A faster rhythm can land inside a previous gate. Queue the release at the
                // new attack's beat so the event scheduler emits Note Off first.
                for (auto& voice : voices) {
                    if (!voice.used || !voice.sounding || voice.part != padboardPart) continue;
                    const auto& drum = heldDrums[voice.note];
                    if (!canStrike(drum) || voice.key != drum.command.id) continue;
                    voice.manualDrum = false;
                    voice.scheduled = true;
                    voice.until = hit.beat;
                }
                for (const auto& drum : heldDrums) {
                    if (!canStrike(drum)) continue;
                    auto strike = drum.command;
                    strike.type = Command::Schedule;
                    strike.beat = hit.beat;
                    strike.until = hit.beat + hit.gap * .55;
                    strike.velocity = retriggerVelocity(retrigger, strike.velocity, strike.pitches[0],
                        hit.beat, barStart, barLength);
                    startVoices(strike, send, sound);
                }
                lastRetriggerBeat = hit.beat;
                hit = nextRetriggerHit(retrigger.rhythm, hit.beat + 1e-6, barStart, barLength);
                continue;
            }
            if (arpProgram.count > 0 && !arpVoice.used && arpBeat < beat) {
                const auto pitch = nextArpPitch();
                const auto key = nextArpKey++;
                if (nextArpKey == 0) nextArpKey = 0x80000000u;
                arpVoice = {true, false, false, true, 1, getChannel(1), pitch,
                    arpProgram.velocity, key, arpBeat, arpBeat + division * arpProgram.gate / 100.0};
                arpIndex = nextArpStep++;
                arpStarted = true;
                due = &arpVoice;
                beat = arpBeat;
            }
            if (!due) break;
            const auto offset = std::clamp(static_cast<int>(
                std::llround(std::max(0.0, beat - clock.beat) / clock.beatPerFrame)), 0, frames - 1);
            if (due->sounding) finish(*due, offset, send, sound);
            else attack(*due, offset, send, sound);
        }
    }

    struct Voice {
        bool used = false;
        bool sounding = false;
        bool release = false;
        bool scheduled = false;
        int part = 0;
        int channel = 0;
        int note = 0;
        int velocity = 0;
        std::uint32_t key = 0;
        double beat = 0;
        double until = 0;
        bool soundReleased = false;
        bool tapRelease = false;
        std::uint64_t attackFrame = 0;
        bool manualDrum = false;
        bool routed = false;
    };

    // Manual attacks and releases also work with no valid host tempo.
    int manualOffset(const Voice& voice, int frames) const
    {
        if (!voice.used || voice.release || (!voice.tapRelease && (!voice.manualDrum || voice.sounding))) return frames;
        const auto frame = voice.attackFrame + (voice.sounding || !voice.manualDrum);
        if (frame <= processedFrames) return 0;
        return static_cast<int>(std::min<std::uint64_t>(frame - processedFrames, frames));
    }

    struct HeldDrum {
        Command command{};
        std::uint64_t armedFrame = 0;
    };

    template <class Send, class Sound>
    void releaseKey(std::uint32_t key, bool allowTap, Send& send, Sound& sound)
    {
        for (auto& voice : voices) {
            if (!voice.used || voice.key != key) continue;
            // A fast swipe can deliver both ends of a manual note in the same audio block.
            if (allowTap && (voice.manualDrum ||
                (voice.part == padboardPart && !voice.scheduled && voice.attackFrame == processedFrames))) {
                voice.tapRelease = true;
            }
            else finish(voice, 0, send, sound);
        }
    }

    struct Destination {
        int count = 0;
        int id = 0;
        bool sent = false;
    };

    template <class Send, class Sound>
    void startVoices(const Command& command, Send& send, Sound& sound)
    {
        std::array<Voice*, maxPadPitches> free{};
        const auto required = command.pitchCount == 0 ? 1 : command.pitchCount;
        if (required < 1 || required > static_cast<int>(free.size())) return;
        int found = 0;
        for (auto& voice : voices) {
            if (voice.used) continue;
            free[found++] = &voice;
            if (found == required) break;
        }
        if (found != required) return;
        for (int i = 0; i < required; ++i) {
            auto& voice = *free[i];
            const int pitch = command.pitchCount == 0 ? command.note : command.pitches[i];
            voice = {true, false, false, command.type == Command::Schedule, command.part,
                     command.channel, pitch, command.velocity, command.id, command.beat, command.until};
            if (command.type == Command::DrumPad) {
                voice.manualDrum = true;
                voice.attackFrame = processedFrames;
                // Keep successive attacks on one pad distinct, even if they arrive in one callback.
                for (const auto& previous : voices) {
                    if (previous.used && previous.manualDrum && previous.tapRelease &&
                        previous.channel == voice.channel && previous.note == pitch) {
                        voice.attackFrame = std::max(voice.attackFrame, previous.attackFrame + 1);
                    }
                }
            } else if (!voice.scheduled) attack(voice, 0, send, sound);
        }
    }

    template <class Send, class Sound>
    void resetArp(Send& send, Sound& sound, const char* reason)
    {
        if (arpVoice.used) finish(arpVoice, 0, send, sound, reason);
        arpStarted = false;
        arpPosition = 0;
    }

    std::uint32_t random()
    {
        prng ^= prng << 13;
        prng ^= prng >> 17;
        prng ^= prng << 5;
        return prng;
    }

    int nextArpPitch()
    {
        if (arpProgram.direction == ArpProgram::Random) {
            arpPosition = static_cast<int>(random() % arpProgram.count);
        } else if (arpProgram.direction == ArpProgram::Walk) {
            if (arpStarted) {
                const auto turn = random() % 4;
                arpPosition = std::clamp(arpPosition + (turn == 0 ? -1 : turn == 1 ? 0 : 1),
                    0, arpProgram.count - 1);
            }
        }
        const int pitch = arpProgram.pitches[arpPosition];
        if (arpProgram.direction == ArpProgram::Ordered) arpPosition = (arpPosition + 1) % arpProgram.count;
        return pitch;
    }

#ifdef WEBCHORDUS_ARP_TRACE
    void traceArp(const Voice& voice, int offset, int noteId, bool on, bool attempted, bool sent, const char* reason)
    {
        if (&voice != &arpVoice || clock.time >= traceUntil) return;
        auto trace = blockTrace;
        trace.reason = reason;
        trace.targetBeat = on ? voice.beat : voice.until;
        trace.eventBeat = clock.beat + offset * clock.beatPerFrame;
        trace.offset = trace.blockOffset + offset;
        trace.channel = voice.channel + 1;
        trace.noteId = noteId;
        trace.on = on;
        trace.attempted = attempted;
        trace.sent = sent;
        arpTraces.push(trace);
    }
#endif

    template <class Send, class Sound>
    void attack(Voice& voice, int offset, Send& send, Sound& sound)
    {
        auto& destination = notes[voice.channel][voice.note];
        voice.routed = daw[voice.part].load();
        const bool newAttack = voice.routed && destination.count == 0;
        if (newAttack) {
            destination.id = nextNoteId;
            nextNoteId = nextNoteId == -1000 ? -10000 : nextNoteId + 1;
            destination.sent = send(OutputNote{true, voice.part, voice.channel, voice.note, voice.velocity, destination.id, offset});
        }
#ifdef WEBCHORDUS_ARP_TRACE
        traceArp(voice, offset, destination.id, true, newAttack, newAttack && destination.sent, blockTrace.reason);
#endif
        if (voice.routed) ++destination.count;
        voice.sounding = true;
        voice.attackFrame = processedFrames + offset;
        if (&voice == &arpVoice) arpEvents.push({audioGeneration, voice.key, arpIndex,
            voice.note, arpProgram.division, voice.velocity, true});
        sound(OutputNote{true, voice.part, voice.channel, voice.note, voice.velocity, static_cast<int>(voice.key), offset});
    }

    template <class Send, class Sound>
    void finish(Voice& voice, int offset, Send& send, Sound& sound, [[maybe_unused]] const char* reason = "gate")
    {
        if (voice.sounding) {
            if (!voice.soundReleased) {
                if (&voice == &arpVoice) arpEvents.push({audioGeneration, voice.key, arpIndex,
                    voice.note, arpProgram.division, 0, false});
                sound(OutputNote{false, voice.part, voice.channel, voice.note, 0, static_cast<int>(voice.key), offset});
                voice.soundReleased = true;
            }
            auto& destination = notes[voice.channel][voice.note];
            if (!voice.routed) { voice = {}; return; }
            const bool attempted = destination.count == 1 && destination.sent;
            const bool sent = attempted && send(OutputNote{false, voice.part, voice.channel, voice.note, 0, destination.id, offset});
#ifdef WEBCHORDUS_ARP_TRACE
            traceArp(voice, offset, destination.id, false, attempted, sent, reason);
#endif
            if (attempted && !sent) {
                voice.release = true;
                return;
            }
            --destination.count;
        }
        voice = {};
    }

    Queue<Command, 512> commands;
    Queue<ArpProgram, 32> arpCommands;
    Queue<ArpEvent, 128> arpEvents;
#ifdef WEBCHORDUS_ARP_TRACE
    Queue<ArpTrace, 32> arpTraces;
    ArpTrace blockTrace{};
    int traceBlocks = 0;
    double traceUntil = 0;
#endif
    ArpProgram arpProgram{};
    Voice arpVoice{};
    std::int64_t nextArpStep = 0;
    std::int64_t arpIndex = 0;
    std::uint32_t nextArpKey = 0x80000000u;
    std::uint32_t prng;
    int arpPosition = 0;
    bool arpStarted = false;
    Queue<Transport, 128> snapshots;
    std::atomic<int> channels[defaultMidiChannels.size()]{
        {defaultMidiChannels[0]}, {defaultMidiChannels[1]}, {defaultMidiChannels[padboardPart]}};
    std::atomic<bool> daw[3]{{true},{true},{true}};
    std::atomic<int> outputMode{0};
    std::atomic<std::uint32_t> generation{0};
    std::array<std::array<Destination, 128>, 16> notes{};
    std::array<Voice, 256> voices{};
    std::array<HeldDrum, 128> heldDrums{};
    RetriggerSettings retrigger{};
    double lastRetriggerBeat = -std::numeric_limits<double>::infinity();
    std::uint64_t processedFrames = 0;
    std::uint32_t audioGeneration = 0;
    int nextNoteId = -10000;
    double expectedBeat = 0;
    std::int64_t expectedSample = 0;
    Transport clock{};
};

}
