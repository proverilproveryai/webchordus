#include "performance.hpp"

#include <iostream>
#include <stdexcept>
#include <vector>

using namespace webchordus;

void check(bool valid, const char* message)
{
    if (!valid) throw std::runtime_error(message);
}

void testNativeArp()
{
    Performance performance;
    std::vector<OutputNote> output;
    Transport clock;
    clock.valid = true;
    clock.tempo = 120;
    clock.beatPerFrame = 0.001;
    auto block = [&](double beat, bool playing, double step = 0.001, int frames = 100) {
        clock.beat = beat;
        clock.playing = playing;
        clock.beatPerFrame = step;
        output.clear();
        performance.process(clock, frames, [&](OutputNote note) {
            output.push_back(note);
            return true;
        });
    };
    ArpProgram program;
    program.pitches[0] = 60;
    program.pitches[1] = 67;
    program.count = 2;
    program.division = 2; // Sixteenths.
    program.gate = 50;
    check(performance.submitArp(program), "could not submit Arp program");
    block(0, true);
    check(output.size() == 1 && output[0].on && output[0].offset == 0 &&
        output[0].note == 60 && output[0].channel == 2, "first Arp step was not on the grid");
    ArpEvent event{};
    check(performance.readArpEvent(event) && event.on && event.index == 0 &&
        event.note == 60, "Arp observer did not report the played step");

    block(0.1, true);
    check(output.size() == 1 && !output[0].on && output[0].offset == 25, "gate was not on the grid");
    block(0.2, true, 0.002);
    check(output.size() == 2 && output[0].on && output[0].offset == 25 &&
        output[0].note == 67 && !output[1].on && std::abs(output[1].offset - 87.5) <= 0.5,
        "new tempo shifted the grid or gate");
    block(0.4, true, 0.002);
    check(output.size() == 1 && output[0].note == 60 && output[0].offset == 50,
        "Arp stopped without another browser packet");

    Transport observed;
    while (performance.readTransport(observed)) {}
    const auto revision = observed.revision;
    clock.hasSample = true;
    clock.sample = 100;
    block(0.6, true, 0.002);
    clock.sample = 200;
    clock.tempo = 126;
    block(0.81, true, 0.002);
    while (performance.readTransport(observed)) {}
    check(observed.revision == revision, "tempo automation was mistaken for a seek");
    clock.hasSample = false;

    block(3.21, true);
    check(output.size() == 2 && !output[0].on && output[0].offset == 0 &&
        output[1].on && output[1].offset == 40, "seek replayed a step before the new grid");
    block(3.31, false);
    check(output.size() == 1 && !output[0].on, "Stop left an Arp note held");
    block(4, true);
    check(output.empty(), "Stop leaked the old program after restart");

    clock.loopStart = 0.25;
    clock.loopEnd = 0.75;
    check(performance.submitArp(program), "could not restore Arp program");
    block(0.5, true);
    check(output.size() == 1 && output[0].on && output[0].offset == 0, "could not start inside loop");
    block(0.6, true);
    check(output.size() == 1 && !output[0].on && output[0].offset == 25, "loop gate was late");
    block(0.7, true, 0.001, 50);
    check(output.empty(), "Arp played at the excluded loop end");
    block(0.25, true);
    check(output.size() == 1 && output[0].on && output[0].offset == 0, "Arp missed the first step of the loop");
    performance.setChannel(1, 15);
    block(0.35, true);
    check(output.size() == 1 && !output[0].on && output[0].channel == 2, "channel change left an Arp note held");
    block(0.45, true);
    check(output.size() == 1 && output[0].on && output[0].channel == 15 &&
        output[0].offset == 50, "Arp moved off-grid after a channel change");
    performance.flush();
    block(0.55, true);
    check(output.size() == 1 && !output[0].on, "disconnect left an Arp note held");
    block(0.65, true);
    check(output.empty(), "disconnected browser still controlled Arp");
}

void testArpRestartsWithHeldNotes()
{
    Performance performance;
    ArpProgram program;
    program.pitches[0] = 60;
    program.count = 1;
    program.division = 2;
    program.hold = true;
    check(performance.submitArp(program), "could not arm Hold before transport");
    const auto block = [&](int sample, bool playing, int frames = 256) {
        Transport clock;
        clock.valid = true;
        clock.playing = playing;
        clock.hasSample = true;
        clock.sample = sample;
        clock.beatPerFrame = 1.0 / 24000;
        clock.beat = sample * clock.beatPerFrame;
        clock.tempo = 120;
        std::vector<OutputNote> output;
        performance.process(clock, frames, [&](OutputNote note) {
            output.push_back(note);
            return true;
        });
        return output;
    };

    check(block(0, false).empty(), "Arp played before Start");
    const auto start = block(0, true);
    check(start.size() == 1 && start[0].on && start[0].offset == 0, "Start missed the held note");
    const auto stop = block(256, false);
    check(stop.size() == 1 && !stop[0].on && stop[0].id == start[0].id, "Stop failed to release Hold");
    const auto restart = block(96001, true);
    check(restart.size() == 1 && restart[0].on && restart[0].offset == 0 &&
        restart[0].note == 60, "restart missed the first sixteenth before browser resync");

    int attacks = 1;
    bool firstReleased = false;
    for (int position = 96257; position < 192000; position += 256) {
        for (const auto& note : block(position, true, std::min(256, 192000 - position))) {
            if (!note.on) {
                if (note.id == restart[0].id) {
                    check(position + note.offset == 99000, "recovered attack shifted its gate");
                    firstReleased = true;
                }
                continue;
            }
            check(position + note.offset == 96000 + attacks * 6000, "restart shifted the sixteenth-note grid");
            ++attacks;
        }
    }
    check(attacks == 16 && firstReleased, "first bar missed an attack or the recovered note's release");

    program.hold = false;
    check(performance.submitArp(program), "could not disable Hold");
    check(block(192000, true).size() == 1, "disabling Hold while a note is held changed the grid");
    const auto next = block(192256, true);
    check(next.empty(), "disabling Hold retriggered the current step");
    block(192512, false);
    check(block(0, true).empty(), "restart played a non-latched program");

    program.hold = true;
    check(performance.submitArp(program), "could not enable Hold");
    check(block(6000, true).size() == 1, "could not play with Hold enabled");
    block(6256, false);
    performance.flush();
    check(block(0, true).empty(), "owner change leaked a latched program");
}

void testArpWaitsForGridAwayFromStart()
{
    const auto firstAttack = [](int firstSample, bool alreadyPlaying, double gridBias) {
        Performance performance;
        const auto block = [&](int sample) {
            Transport clock;
            clock.valid = clock.playing = clock.hasSample = true;
            clock.sample = sample;
            clock.tempo = 120;
            clock.beatPerFrame = 1.0 / 24000;
            clock.beat = (sample + gridBias) * clock.beatPerFrame;
            int attack = -1;
            performance.process(clock, 128, [&](const OutputNote& note) {
                if (note.on) attack = sample + note.offset;
                return true;
            });
            return attack;
        };
        if (alreadyPlaying) block(firstSample - 128);
        ArpProgram program;
        program.pitches[0] = 60;
        program.count = 1;
        program.division = 2;
        check(performance.submitArp(program), "could not arm Arp");
        for (int sample = firstSample; sample < 13000; sample += 128) {
            const auto attack = block(sample);
            if (attack >= 0) return attack;
        }
        return -1;
    };

    check(firstAttack(6001, false, 0.25) == 6001, "Start skipped a step one rounded sample late");
    check(firstAttack(6002, false, 0) == 12000, "Start replayed a step more than one sample late");
    check(firstAttack(6300, false, 0) == 12000, "off-grid Start played an extra note");
    check(firstAttack(6001, true, 0) == 12000, "live string press replayed a step behind the grid");
    check(firstAttack(6300, true, 0) == 12000, "live string press played before the next sixteenth");
}

void testArpRunsWithoutBrowserPackets()
{
    constexpr auto framesPerBeat = 24000;
    constexpr int framesPerBlock[] = {32, 128, 265, 513, 31, 1024, 79};
    for (const int division : {1, 2, 3}) {
        Performance performance;
        ArpProgram program;
        program.pitches[0] = 60;
        program.pitches[1] = 67;
        program.count = 2;
        program.division = division;
        program.direction = ArpProgram::Walk;
        check(performance.submitArp(program), "Arp seed failed");
        const int interval = static_cast<int>(std::lround(ArpProgram::divisions[division] * framesPerBeat));
        constexpr int count = 128;
        int attacks = 0;
        int releases = 0;
        for (int position = 0, index = 0; position < count * interval; ++index) {
            const auto frames = std::min(framesPerBlock[index % std::size(framesPerBlock)], count * interval - position);
            Transport clock;
            clock.valid = true;
            clock.playing = true;
            clock.beat = position / static_cast<double>(framesPerBeat);
            clock.beatPerFrame = 1.0 / framesPerBeat;
            clock.tempo = 120;
            clock.hasSample = true;
            clock.sample = position;
            performance.process(clock, frames, [&](const OutputNote& note) {
                const auto expected = note.on ? attacks++ * interval : releases++ * interval + interval / 2;
                check(position + note.offset == expected, "Arp note drifted off the host's sample grid");
                check(note.note == 60 || note.note == 67, "Walk selected a note outside the program");
                return true;
            });
            position += frames;
        }
        check(attacks == count && releases == count, "Long Arp phrase missed an attack or release");
    }
}

void testArpAtArrangerLoopBoundary()
{
    for (const int firstBeat : {0, 36}) {
        const double tempo = firstBeat == 0 ? 120 : 110;
        const double framesPerBeat = 48000 * 60 / tempo;
        const int loopFrames = static_cast<int>(std::llround(4 * framesPerBeat));
        for (const int tail : {-1, 0, 1, 128}) {
            Performance performance;
            const int first = static_cast<int>(std::llround(firstBeat * framesPerBeat));
            const int end = first + loopFrames;
            Transport observed;
            const auto block = [&](int sample, int frames, auto&& observe) {
                Transport clock;
                clock.valid = clock.playing = clock.hasSample = true;
                clock.sample = sample;
                clock.beat = firstBeat + (sample - first) / framesPerBeat;
                clock.beatPerFrame = 1.0 / framesPerBeat;
                clock.tempo = tempo;
                clock.loopStart = firstBeat;
                clock.loopEnd = firstBeat + 4;
                performance.process(clock, frames, [&](const OutputNote& note) {
                    observe(note);
                    return true;
                });
                while (performance.readTransport(observed)) {}
            };
            const auto ignore = [](const OutputNote&) {};
            const int middle = first + static_cast<int>(std::llround(2 * framesPerBeat));
            block(middle, 64, ignore);
            ArpProgram program;
            program.pitches[0] = 60;
            program.count = 1;
            program.division = 2;
            check(performance.submitArp(program), "could not arm Arp during the loop");
            for (int sample = middle + 64; sample < end - 128;) {
                const int frames = std::min(257, end - 128 - sample);
                block(sample, frames, ignore);
                sample += frames;
            }
            for (int pass = 0; pass < 3; ++pass) {
                const auto beforeWrap = observed.revision;
                const auto barRevision = observed.barRevision;
                int attacks = 0;
                const int oldBlock = end - 128;
                const auto checkAttack = [&](const OutputNote& note, int position) {
                    if (!note.on) return;
                    const int expected = attacks == 0 && tail == -1 ? 1 :
                        static_cast<int>(std::llround(attacks * framesPerBeat / 4));
                    check(position == expected, "Arranger loop missed or duplicated a sixteenth");
                    check(std::abs(note.beat - (firstBeat + double(position) / framesPerBeat)) < 1e-10,
                        "Arranger loop events used the previous pass's PPQ");
                    ++attacks;
                };
                block(oldBlock, 128 + std::max(0, tail), [&](const OutputNote& note) {
                    if (note.on) {
                        check(note.offset >= 128 && tail > 0, "Arp attacked at the excluded end");
                        checkAttack(note, note.offset - 128);
                    }
                });
                for (int position = std::abs(tail); position < loopFrames - 128;) {
                    const int frames = std::min(257, loopFrames - 128 - position);
                    block(first + position, frames, [&](const OutputNote& note) {
                        checkAttack(note, position + note.offset);
                    });
                    position += frames;
                }
                check(attacks == 16, "full Arranger loop did not have 16 attacks");
                check(observed.revision == beforeWrap + 1 && observed.barRevision == barRevision &&
                    observed.loopOffset == (pass + 1) * 4, "Arranger loop advanced the transport more than once");
            }
        }
    }
}

void testArpReleasesAtSplitLoopBoundary()
{
    Performance performance;
    ArpProgram program;
    program.pitches[0] = 60;
    program.count = 1;
    program.division = 2;
    program.gate = 90;
    check(performance.submitArp(program), "could not arm Arp at loop end");
    const auto block = [&](int sample, int frames) {
        Transport clock;
        clock.valid = clock.playing = clock.hasSample = true;
        clock.sample = sample;
        clock.beat = double(sample) / 24000;
        clock.beatPerFrame = 1.0 / 24000;
        clock.tempo = 120;
        clock.loopEnd = 0.3;
        std::vector<OutputNote> output;
        performance.process(clock, frames, [&](const OutputNote& note) {
            output.push_back(note);
            return true;
        });
        return output;
    };

    const auto old = block(6000, 1180);
    check(old.size() == 1 && old[0].on, "Arp did not hold a note before the boundary");
    const auto across = block(7180, 128);
    check(across.size() == 2 && !across[0].on && across[0].id == old[0].id && across[1].on &&
        across[0].offset == 20 && across[1].offset == 20 && across[1].beat == 0,
        "the old note was not released before the new attack at the boundary");
    const auto next = block(108, 128);
    check(next.empty(), "the next callback retriggered the first note of the new pass");
}

void testBitwigLoopSamplePositionCatchesUp()
{
    constexpr double tempo = 110;
    constexpr double beatPerFrame = tempo / (60 * 48000);
    Performance performance;
    ArpProgram program;
    program.pitches[0] = 60;
    program.count = 1;
    program.division = 2;
    check(performance.submitArp(program), "could not arm Arp in Bitwig loop");
    Transport observed;
    const auto block = [&](double beat, int sample, double bpm = tempo) {
        Transport clock;
        clock.valid = clock.playing = clock.hasSample = true;
        clock.beat = beat;
        clock.sample = sample;
        clock.beatPerFrame = bpm / (60 * 48000);
        clock.tempo = bpm;
        clock.loopEnd = 8;
        std::vector<OutputNote> output;
        performance.process(clock, 512, [&](const OutputNote& note) {
            output.push_back(note);
            return true;
        });
        while (performance.readTransport(observed)) {}
        return output;
    };

    block(8 - 512 * beatPerFrame, 208942);
    const auto beforeWrap = observed.revision;
    const auto attack = block(0, 209454);
    check(attack.size() == 1 && attack[0].on && attack[0].offset == 0 &&
        observed.revision == beforeWrap + 1, "Bitwig's PPQ return missed the first attack");
    // Recorded host positions: PPQ already wrapped, the project sample counter resets one callback later.
    constexpr int trailingSamples[] = {511, 1024, 1536, 2047, 2559};
    for (int i = 0; i < 5; ++i) {
        const auto output = block((i + 1) * 512 * beatPerFrame, trailingSamples[i]);
        check(output.empty() && observed.revision == beforeWrap + 1,
            "Bitwig's sample counter released the first attack before its gate");
    }
    const auto release = block(3072 * beatPerFrame, 3071);
    check(release.size() == 1 && !release[0].on && release[0].id == attack[0].id &&
        release[0].offset == 201, "first attack did not play its full gate");

    for (int position = 3584; position < 6144; position += 512) {
        check(block(position * beatPerFrame, position - 1).empty(), "Arp attacked before the next sixteenth");
    }
    const auto next = block(6144 * beatPerFrame, 6143);
    check(next.size() == 1 && next[0].on && next[0].offset == 401, "Arp did not resume on the sixteenth grid");
    const auto previousRevision = observed.revision;
    const auto seek = block(4.09, 107007, 126);
    check(seek.size() == 1 && !seek[0].on && seek[0].id == next[0].id &&
        seek[0].offset == 0 && observed.revision == previousRevision + 1, "manual PPQ seek left the old note sounding");
}

void testPadboardMidi()
{
    Performance performance;
    const auto block = [&](bool playing = false) {
        Transport clock;
        clock.valid = true;
        clock.playing = playing;
        clock.beatPerFrame = 1.0 / 24000;
        std::vector<OutputNote> output;
        performance.process(clock, 64, [&](const OutputNote& note) {
            output.push_back(note);
            return true;
        });
        return output;
    };
    const auto pad = [&](std::uint32_t id, std::initializer_list<std::uint8_t> pitches) {
        Command command{Command::On, id, 0, 0, padboardPart, 0, 90};
        command.pitchCount = static_cast<int>(pitches.size());
        std::copy(pitches.begin(), pitches.end(), command.pitches.begin());
        check(performance.submit(command), "Padboard queue rejected press");
    };
    const auto off = [&](std::uint32_t id) {
        check(performance.submit({Command::Off, id}), "Padboard queue rejected release");
    };

    pad(1, {36});
    pad(2, {99});
    const auto drum = block();
    check(drum.size() == 2 && drum[0].on && drum[1].on && drum[0].note == 36 && drum[1].note == 99 &&
        drum[0].channel == 0 && drum[1].channel == 0, "Drum did not play its full range on channel 1 while stopped");
    off(1);
    off(2);
    block();

    pad(3, {60, 64, 67, 71});
    pad(4, {64, 67, 72});
    const auto chord = block();
    check(chord.size() == 5 && std::all_of(chord.begin(), chord.end(), [](const OutputNote& note) {
        return note.on && note.offset == 0 && note.channel == 0;
    }), "Chord pitches were not simultaneous or overlapping pitches retriggered");
    off(3);
    const auto firstRelease = block();
    check(firstRelease.size() == 2 && !firstRelease[0].on && !firstRelease[1].on &&
        firstRelease[0].note == 60 && firstRelease[1].note == 71, "shared chord pitches released early");
    performance.setChannel(padboardPart, 15);
    const auto released = block();
    check(released.size() == 3 && std::all_of(released.begin(), released.end(), [](const OutputNote& note) {
        return !note.on && note.channel == 0;
    }), "Padboard left notes on its old channel");
    off(4);
    check(block().empty(), "stale Padboard release emitted another Note Off");

    pad(5, {60, 64, 67});
    const auto newChannel = block(true);
    check(newChannel.size() == 3 && newChannel[0].on && newChannel[0].channel == 15,
        "Padboard switch did not use selected channel 16");
    const auto stop = block();
    check(stop.size() == 3 && std::none_of(stop.begin(), stop.end(), [](const OutputNote& note) {
        return note.on;
    }), "Stop left Padboard notes sounding");
    pad(6, {60});
    check(block().size() == 1, "Padboard failed to resume while stopped");
    performance.flush();
    const auto disconnect = block();
    check(disconnect.size() == 1 && !disconnect[0].on && disconnect[0].channel == 15,
        "Owner reset left a Padboard note sounding");
}

void testDrumRetrigger()
{
    const std::array<std::vector<int>, 3> patterns{{
        {0, 3, 6, 8, 11, 14}, {0, 4, 8, 10, 12, 13, 14, 15}, {0, 2, 3, 8, 11, 13, 15}
    }};
    for (std::size_t pattern = 0; pattern < patterns.size(); ++pattern) {
        double from = 8;
        for (const int step : patterns[pattern]) {
            const auto hit = nextRetriggerHit(static_cast<int>(retriggerDivisions.size() + pattern), from, 8, 4);
            check(hit.beat == 8 + step / 4.0, "Incorrect preset attack position");
            from = hit.beat + 1e-6;
        }
        check(nextRetriggerHit(static_cast<int>(retriggerDivisions.size() + pattern), from, 8, 4).beat == 12,
            "Preset did not restart on the next bar");
    }
    const RetriggerSettings accents{true, 2, 1, 100, 1};
    check(retriggerVelocity(accents, 90, 36, 0, 0, 4) > retriggerVelocity(accents, 90, 36, .25, 0, 4),
        "Accent profile did not distinguish downbeat from ghost note");
    auto newDynamics = accents;
    newDynamics.seed = 13;
    bool different = false;
    for (int step = 0; step < 16; ++step) {
        different |= retriggerVelocity(accents, 90, 36, step / 4.0, 0, 4) !=
            retriggerVelocity(newDynamics, 90, 36, step / 4.0, 0, 4);
    }
    check(different, "Reseeding had no effect on the generated profile");
    newDynamics.depth = 0;
    check(retriggerVelocity(newDynamics, 90, 36, 0, 0, 4) == 90, "Zero depth changed velocity");

    Performance performance;
    Transport clock;
    clock.valid = true;
    clock.playing = true;
    clock.tempo = 120;
    clock.beatPerFrame = .001;
    clock.numerator = 4;
    clock.denominator = 4;
    const auto block = [&](double beat, int frames) {
        clock.beat = beat;
        std::vector<OutputNote> events;
        performance.process(clock, frames, [&](const OutputNote& note) {
            events.push_back(note);
            return true;
        });
        return events;
    };
    const auto profile = [&](RetriggerSettings settings) {
        Command command{Command::SetRetrigger};
        command.retrigger = settings;
        check(performance.submit(command), "Could not update the drum profile");
    };
    const auto pad = [&](int id, int pitch, RetriggerSettings settings) {
        profile(settings);
        Command command{Command::DrumPad, static_cast<std::uint32_t>(id), 0, 0, padboardPart, 0, 90};
        command.pitchCount = 1;
        command.pitches[0] = pitch;
        check(performance.submit(command), "Could not press a drum pad");
    };
    const auto off = [&](int id) {
        check(performance.submit({Command::Off, static_cast<std::uint32_t>(id)}), "Could not release a drum pad");
    };
    RetriggerSettings settings{true, 2, 0, 50, 1};
    block(0, 50);
    pad(1, 36, settings);
    off(1);
    check(block(.05, 80).empty(), "Tap before the grid armed a repeat");
    pad(2, 38, settings);
    auto events = block(.13, 420);
    check(events.size() == 3 && events[0].on && events[0].offset == 120 &&
        !events[1].on && events[1].offset == 258 && events[2].on && events[2].offset == 370,
        "Retrigger did not attack and gate on the sixteenth grid");
    off(2);
    events = block(.55, 20);
    check(events.size() == 1 && !events[0].on && events[0].offset == 0, "Released pad kept repeating");

    pad(3, 36, {});
    off(3);
    events = block(.57, 30);
    check(events.size() == 2 && events[0].on && !events[1].on && events[1].offset > events[0].offset,
        "Quick manual hit did not emit distinct note on and off");
    clock.playing = false;
    block(.6, 20);
    pad(4, 36, settings);
    events = block(.6, 60);
    check(events.size() == 1 && events[0].on && events[0].offset == 0, "Stopped transport did not play a manual hit");
    clock.playing = true;
    events = block(.66, 120);
    check(events.size() == 2 && !events[0].on && events[0].offset == 0 && events[1].on && events[1].offset == 90,
        "Start did not switch a held manual drum to the grid");
    clock.playing = false;
    events = block(.78, 20);
    check(events.size() == 1 && !events[0].on, "Stop did not release a retrigger");
    clock.playing = true;
    check(block(0, 1000).empty(), "Stop left a pad armed on restart");

    settings.rhythm = 8;
    settings.velocity = 2;
    settings.depth = 100;
    clock.loopStart = 0;
    clock.loopEnd = 3.5;
    clock.numerator = 7;
    clock.denominator = 8;
    block(0, 100);
    pad(5, 36, settings);
    pad(6, 38, settings);
    events = block(.1, 3450);
    std::vector<double> attacks;
    std::vector<int> velocities;
    for (const auto& event : events) {
        if (event.on && event.note == 36) {
            attacks.push_back(event.beat);
            velocities.push_back(event.velocity);
        }
    }
    const std::array<double, 8> expected{.875, 1.75, 2.1875, 2.625, 2.84375, 3.0625, 3.28125, 0};
    check(attacks.size() == expected.size() && std::equal(attacks.begin(), attacks.end(), expected.begin(),
        [](double a, double b) { return std::abs(a - b) <= .00051; }), "7/8 pattern missed an attack at the loop wrap");
    check(velocities.front() != velocities[1], "Generated velocities had no variation");
    events = block(.05, 1000);
    const auto repeated = std::find_if(events.begin(), events.end(), [](const OutputNote& event) {
        return event.on && event.note == 36;
    });
    check(repeated != events.end() && repeated->velocity == velocities.front(), "Velocity changed on the next loop pass");

    events = block(0, 80);
    check(std::count_if(events.begin(), events.end(), [](const OutputNote& event) {
        return event.on && event.offset == 0;
    }) == 2, "Seek did not resume both held drums at the new position");
    performance.setChannel(padboardPart, 15);
    events = block(.08, 1000);
    check(events.size() == 2 && std::none_of(events.begin(), events.end(), [](const OutputNote& event) {
        return event.on || event.channel != 0;
    }), "Channel change left held drums sounding or rearmed them");

    clock.loopEnd = 0;
    clock.tempo = 90;
    clock.beatPerFrame = .0005;
    settings.rhythm = 1;
    pad(7, 42, settings);
    events = block(1.08, 1000);
    check(events.size() == 1 && events[0].on && events[0].offset == 840 && events[0].channel == 15,
        "Tempo change shifted the retrigger off the grid");
    performance.flush();
    events = block(1.58, 1000);
    check(events.size() == 1 && !events[0].on && events[0].offset == 0, "Clearing pads left a retrigger armed");

    clock.beatPerFrame = .001;
    clock.tempo = 120;
    clock.numerator = 4;
    clock.denominator = 4;
    settings = {true, 0, 0, 50, 1};
    pad(8, 36, settings);
    events = block(0, 100);
    check(events.size() == 1 && events[0].on && events[0].velocity == 90, "Quarter-note attack missing");
    settings.rhythm = 2;
    settings.velocity = 1;
    settings.depth = 100;
    profile(settings);
    events = block(.1, 200);
    check(events.size() == 2 && !events[0].on && events[1].on &&
        events[0].offset == 150 && events[1].offset == 150 &&
        events[1].velocity == retriggerVelocity(settings, 90, 36, .25, 0, 4),
        "Live rhythm change didn't shorten the old gate and attack with the new velocity");
    settings.enabled = false;
    profile(settings);
    events = block(.3, 550);
    check(events.size() == 1 && !events[0].on && events[0].offset == 88,
        "Turning retrigger off interrupted the gate or played a manual note");
    pad(9, 38, settings);
    events = block(.85, 100);
    check(events.size() == 1 && events[0].on && events[0].note == 38, "New press didn't play a manual note");
    settings.enabled = true;
    settings.rhythm = 1;
    clock.loopStart = 0;
    clock.loopEnd = 1;
    profile(settings);
    events = block(.95, 100);
    check(std::count_if(events.begin(), events.end(), [](const OutputNote& event) {
        return event.on && event.offset == 50 && event.beat == 0;
    }) == 2, "New rhythm didn't play both held drums at the loop start");
}

void testFastDrumTaps()
{
    Performance performance;
    Transport clock;
    clock.valid = true;
    clock.beatPerFrame = .001;
    const auto block = [&](int frames) {
        std::vector<OutputNote> output;
        performance.process(clock, frames, [&](const OutputNote& event) {
            output.push_back(event);
            return true;
        });
        if (clock.playing) clock.beat += clock.beatPerFrame * frames;
        return output;
    };
    const auto tap = [&](std::uint32_t id) {
        Command command{Command::DrumPad, id, 0, 0, padboardPart, 0, 90};
        command.pitches[0] = 36;
        command.pitchCount = 1;
        check(performance.submit(command) && performance.submit({Command::Off, id}), "Could not queue drum tap");
    };

    for (int id = 1; id <= 3; ++id) tap(id);
    auto events = block(16);
    check(events.size() == 6, "Fast same-pad taps collapsed in a single audio block");
    for (int index = 0; index < 3; ++index) {
        const auto& on = events[index * 2];
        const auto& off = events[index * 2 + 1];
        check(on.on && !off.on && on.id == off.id && on.note == 36 && on.offset == index && off.offset == index + 1,
            "Fast drum taps weren't emitted in sample order");
    }

    clock.playing = true;
    tap(4);
    tap(5);
    events = block(1);
    check(events.size() == 1 && events[0].on, "Manual drum didn't hit on the first frame");
    events = block(4);
    check(events.size() == 3 && !events[0].on && events[1].on && !events[2].on &&
        events[0].offset == 0 && events[1].offset == 0 && events[2].offset == 1,
        "Pending same-pad taps did not carry over to the next block");

    for (int stopReason = 0; stopReason < 3; ++stopReason) {
        clock.playing = true;
        tap(6 + stopReason * 2);
        tap(7 + stopReason * 2);
        events = block(1);
        check(events.size() == 1 && events[0].on, "Manual attack missing before reset");
        if (stopReason == 0) clock.playing = false;
        else if (stopReason == 1) performance.setChannel(padboardPart, 9);
        else performance.flush();
        events = block(4);
        check(events.size() == 1 && !events[0].on, "Stopping or changing owner/channel replayed a pending attack");
        check(block(4).empty(), "Reset left stale drum events");
    }
}

int main()
{
    try {
        Performance performance;
        std::vector<OutputNote> output;
        bool accept = true;
        auto send = [&](OutputNote note) {
            if (!accept) return false;
            output.push_back(note);
            return true;
        };
        auto block = [&](double beat, bool playing, double beatPerFrame = 0.001) {
            Transport snapshot;
            snapshot.valid = true;
            snapshot.playing = playing;
            snapshot.beat = beat;
            snapshot.beatPerFrame = beatPerFrame;
            performance.process(snapshot, 100, send);
        };
        auto on = [&](int id, int part, int note) {
            check(performance.submit({Command::On, static_cast<std::uint32_t>(id), 0, 0, part, note, 100}), "queue full");
        };
        auto off = [&](int id) { performance.submit({Command::Off, static_cast<std::uint32_t>(id)}); };
        auto channel = [&](int part, int value) { performance.setChannel(part, value); };

        on(1, 0, 64);
        on(2, 1, 64);
        block(0, false);
        check(output.size() == 2 && output[0].channel == 1 && output[1].channel == 2, "wrong channels");
        channel(1, 15);
        block(0, false);
        check(output.size() == 3 && !output[2].on && output[2].channel == 2 &&
            output[2].id == output[1].id, "old channel not released");
        on(3, 1, 64);
        block(0, false);
        check(output.back().on && output.back().channel == 15, "new channel not used");
        off(1);
        off(3);
        block(0, false);
        check(!output.back().on && output.back().channel == 15, "manual releases missing");

        output.clear();
        channel(1, 1);
        on(4, 0, 67);
        on(5, 1, 67);
        block(0, false);
        check(output.size() == 1, "shared destination retriggered");
        off(4);
        block(0, false);
        check(output.size() == 1, "shared destination released early");
        accept = false;
        off(5);
        block(0, false);
        accept = true;
        block(0, false);
        check(output.size() == 2 && !output.back().on, "failed Note Off was not retried");

        output.clear();
        block(1, true);
        Transport snapshot;
        while (performance.readTransport(snapshot)) {}
        const auto revision = snapshot.revision;
        performance.submit({Command::Schedule, 6, 0, revision, 1, 72, 100, 1.15, 1.28});
        block(1.1, true, 0.002);
        check(output.size() == 2 && output[0].on && !output[1].on &&
            output[0].offset == 25 && output[1].offset == 90, "wrong timing after tempo change");

        performance.submit({Command::Schedule, 7, 0, revision, 1, 77, 100, 2.0, 2.2});
        block(2, true);
        check(output.size() == 2, "seek leaked stale schedule");
        on(8, 0, 60);
        block(2.1, true);
        block(2.2, false);
        check(output.size() == 4 && output[2].on && !output[3].on, "stop left notes held");
        on(9, 0, 61);
        performance.flush();
        block(2.2, false);
        check(output.size() == 4, "disconnect leaked queued attack");
        testNativeArp();
        testArpRestartsWithHeldNotes();
        testArpWaitsForGridAwayFromStart();
        testArpRunsWithoutBrowserPackets();
        testArpAtArrangerLoopBoundary();
        testArpReleasesAtSplitLoopBoundary();
        testBitwigLoopSamplePositionCatchesUp();
        testPadboardMidi();
        testDrumRetrigger();
        testFastDrumTaps();
        std::cout << "Channel routing, native Arp, timed notes, tempo, seek, loop and release verified.\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
