import assert from 'node:assert/strict';
import test from 'node:test';
import { ARP_DIVISIONS, Arpeggiator, arpPitches } from '../src/arpeggiator.ts';
import { LiveTransport } from '../src/live-transport.ts';
import { InternalTransport, type TransportSnapshot } from '../src/transport.ts';
import type { ArpStep } from '../src/performance-events.ts';
import { type NoteEvent, type PlayingWindow } from '../src/instrument.ts';

const c = [48, 52, 55, 60];
const g = [55, 59, 62, 67];
const inputNotes = new WeakMap<Arpeggiator, number[]>();

function noteEvent(note: number, type: NoteEvent['type'], voice = 'string:' + note): NoteEvent {
  const identity = { note, voice, window: 'lower' as const };
  return type === 'noteOn' ? { ...identity, type, velocity: 90, timbre: 'harp' } : { ...identity, type };
}

function tickArp(arp: Arpeggiator, snapshot: TransportSnapshot, now: number, notes: number[]): void {
  const previous = inputNotes.get(arp) ?? [];
  if (previous !== notes) {
    arp.handleNotes([
      ...previous.filter(note => !notes.includes(note)).map(note => noteEvent(note, 'noteOff')),
      ...notes.filter(note => !previous.includes(note)).map(note => noteEvent(note, 'noteOn')),
    ]);
    inputNotes.set(arp, notes);
  }
  arp.update(snapshot, now);
}

function fixture(onStep?: (step: ArpStep) => void) {
  const events: NoteEvent[] = [];
  const audio: Array<{ at: number; until: number; note: number; cancelled: boolean }> = [];
  const createArp = (slot: PlayingWindow) => new Arpeggiator(slot, {
    scheduleAudio(event, at, until) {
      const voice = { at, until, note: event.note, cancelled: false };
      audio.push(voice);
      return () => { voice.cancelled = true; };
    },
    playMidi(event) { events.push(event); },
  }, onStep);
  return { createArp, audio, events };
}

test('internal tempo changes preserve phase and Start always resets the beat', () => {
  const transport = new InternalTransport();
  assert.deepEqual(transport.read(100), { state: 'stopped', bpm: 120, beat: 0, revision: 0 });
  transport.start(100);
  transport.setTempo(60, 350);
  assert.equal(transport.read(350).beat, 0.5);
  assert.equal(transport.read(850).beat, 1);
  transport.stop(850);
  assert.equal(transport.read(2500).beat, 1);
  transport.start(3000);
  assert.deepEqual(transport.read(3000), { state: 'playing', bpm: 60, beat: 0, revision: 2 });
});

test('direction, octave stacking and turnarounds use distinct pitches', () => {
  assert.deepEqual(arpPitches([48, 52, 58, 55], 1, 0), [48, 52, 55, 58]);
  assert.deepEqual(arpPitches(c, 2, 1), [72, 67, 64, 60, 55, 52, 48]);
  assert.deepEqual(arpPitches(c, 1, 2), [48, 52, 55, 60, 60, 55, 52, 48]);
});

test('each division and gate schedule audio independently of when MIDI becomes due', () => {
  for (const [division, beats] of ARP_DIVISIONS.entries()) {
    const { createArp, audio, events } = fixture();
    const clock = new InternalTransport();
    const arp = createArp('upper');
    arp.settings.division = division;
    arp.settings.gate = 60;
    arp.setArmed(true);
    clock.setTempo(60, 0);
    clock.start(0);
    const tick = (now: number) => tickArp(arp, clock.read(now), now, c);
    tick(0);
    assert.deepEqual(events.map(event => [event.type, event.note]), [['noteOn', 48]]);
    const second = beats * 1000;
    tick(second - 35);
    assert.ok(Math.abs(audio[1].at - second) < 1e-8);
    assert.ok(Math.abs(audio[1].until - second * 1.6) < 1e-8);
    assert.deepEqual(events.map(event => event.type), ['noteOn', 'noteOff']);
    tick(second);
    tick(second + 1);
    assert.deepEqual(events.map(event => [event.type, event.note]), [['noteOn', 48], ['noteOff', 48], ['noteOn', 52]]);
  }
});

test('held string changes rewrite a pending attack and keep the original note-off pitch', () => {
  const { createArp, events, audio } = fixture();
  const arp = createArp('lower');
  arp.settings.division = 1;
  arp.setArmed(true);
  arp.settings.gate = 90;
  const tick = (now: number, chord: number[]) =>
    tickArp(arp, { state: 'playing', bpm: 120, revision: 1, beat: now / 500 }, now, chord);
  tick(0, c);
  tick(220, c);
  tick(221, g);
  assert.equal(audio[1].note, 52);
  assert.equal(audio[1].cancelled, true);
  assert.equal(audio[2].note, 55);
  tick(250, g);
  assert.deepEqual(events.map(event => [event.type, event.note]), [
    ['noteOn', 48], ['noteOff', 48], ['noteOn', 55],
  ]);
});

test('a timbre change only rebuilds a future arpeggio attack on the same beat', () => {
  const { createArp, audio, events } = fixture();
  const arp = createArp('upper');
  arp.settings.division = 1;
  arp.settings.gate = 95;
  arp.setArmed(true);
  const tick = (now: number) => tickArp(arp, { state: 'playing', bpm: 120, revision: 1, beat: now / 500 }, now, c);
  tick(0);
  tick(220);
  arp.refreshPendingAudio(221);
  tick(221);
  assert.equal(audio[0].cancelled, false);
  assert.equal(audio[1].cancelled, true);
  assert.equal(audio[1].at, audio[2].at);
  assert.equal(audio[1].note, audio[2].note);
  assert.deepEqual(events.map(event => event.type), ['noteOn']);
  tick(250);
  assert.deepEqual(events.map(event => [event.type, event.note]), [['noteOn', 48], ['noteOff', 48], ['noteOn', 52]]);
});

test('Stop preserves the latch and swapping or losing transport cancels each window independently', () => {
  const { createArp, events, audio } = fixture();
  const upper = createArp('upper');
  const lower = createArp('lower');
  const clock = new InternalTransport();
  upper.setArmed(true);
  lower.setArmed(true);
  clock.start(0);
  const tick = (now: number) => {
    tickArp(upper, clock.read(now), now, c);
    tickArp(lower, clock.read(now), now, g);
  };
  tick(0);
  clock.stop(50);
  tick(50);
  assert.ok(upper.armed && lower.armed);
  assert.deepEqual(events.map(event => [event.window, event.type]), [
    ['upper', 'noteOn'], ['lower', 'noteOn'], ['upper', 'noteOff'], ['lower', 'noteOff'],
  ]);
  assert.ok(audio.every(voice => voice.cancelled));
  clock.start(500);
  tick(500);
  upper.setArmed(false);
  assert.equal(events.at(-1)?.window, 'upper');
  assert.equal(events.at(-1)?.type, 'noteOff');
  assert.equal(lower.armed, true);
  lower.update({ state: 'lost' }, 550);
  assert.equal(lower.armed, false);
  assert.equal(events.at(-1)?.window, 'lower');
  clock.start(800);
  tick(800);
  assert.equal(events.length, 8);
});

test('Live revision cancels a pre-scheduled attack while an ordinary tempo update keeps the grid', () => {
  const { createArp, events, audio } = fixture();
  const arp = createArp('upper');
  arp.settings.division = 1;
  const clock = new LiveTransport();
  arp.setArmed(true);
  clock.update({ position: 4, tempo: 120, playing: true, at: 0 }, 0);
  tickArp(arp, clock.read(0), 0, c);
  clock.update({ position: 4.2, tempo: 120, playing: true, at: 100 }, 100);
  const before = clock.read(220);
  arp.update(before, 220);
  assert.equal(audio[1].note, 52);

  clock.update({ position: 1.1, tempo: 60, playing: true, at: 225 }, 225);
  const after = clock.read(225);
  assert.ok(before.state === 'playing' && after.state === 'playing' && before.revision !== after.revision);
  arp.update(after, 225);
  assert.equal(audio[1].cancelled, true);
  assert.deepEqual(events.map(event => event.type), ['noteOn', 'noteOff']);
  arp.update(clock.read(625), 625);
  assert.deepEqual(events.map(event => event.note), [48, 48, 48]);
});

test('a clock stall skips expired steps without sending delayed MIDI bursts', () => {
  const steps: ArpStep[] = [];
  const { createArp, events } = fixture(step => steps.push(step));
  const arp = createArp('lower');
  arp.settings.division = 1;
  const transport = new InternalTransport();
  transport.start(0);
  arp.setArmed(true);
  const tick = (now: number) => tickArp(arp, transport.read(now), now, c);
  tick(0);
  tick(220);
  assert.deepEqual(steps.map(step => ({ ...step, index: step.index + 1 })),
    [{ index: 1, division: 0.5, note: 48, at: 0 }]);
  tick(720);
  assert.deepEqual(events.map(event => event.type), ['noteOn', 'noteOff']);
  assert.equal(steps.length, 1);
  tick(750);
  assert.deepEqual(events.map(event => event.note), [48, 48, 60]);
  assert.deepEqual(steps[1], { index: 3, division: 0.5, note: 60, at: 750 });
});

test('Exclusive omits repeated endpoints and Order follows pressed strings', () => {
  assert.deepEqual(arpPitches([67, 60, 64], 1, 3), [60, 64, 67, 64]);
  assert.deepEqual(arpPitches([67, 60, 64, 67], 1, 7), [67, 60, 64]);
  assert.deepEqual(arpPitches([124, 127], 3, 0), [124, 127]);
});

test('Hold preserves legato notes, replaces them on the next phrase and releases when turned off', () => {
  const { createArp, events } = fixture();
  const arp = createArp('lower');
  arp.settings.division = 1;
  const clock = new InternalTransport();
  arp.setArmed(true);
  arp.setHold(true);
  clock.start(0);
  arp.handleNotes([noteEvent(60, 'noteOn'), noteEvent(67, 'noteOn')]);
  arp.update(clock.read(0), 0);
  arp.handleNotes([noteEvent(60, 'noteOff'), noteEvent(67, 'noteOff')]);
  arp.update(clock.read(250), 250);
  assert.deepEqual(events.filter(event => event.type === 'noteOn').map(event => event.note), [60, 67]);

  arp.handleNotes([noteEvent(65, 'noteOn')]);
  arp.update(clock.read(500), 500);
  arp.handleNotes([noteEvent(65, 'noteOff')]);
  arp.setHold(false);
  assert.equal(events.at(-1)?.note, 65);
  assert.equal(events.at(-1)?.type, 'noteOff');
  const length = events.length;
  arp.update(clock.read(750), 750);
  assert.equal(events.length, length);
});

test('Random, Walk and Pattern stay in the held notes and Pattern repeats', () => {
  for (const mode of [4, 5, 6]) {
    const { createArp, events } = fixture();
    const arp = createArp('lower');
    const clock = new InternalTransport();
    arp.setArmed(true);
    arp.settings.direction = mode;
    clock.start(0);
    for (let i = 0; i < 32; i++) tickArp(arp, clock.read(i * 250), i * 250, c);
    const notes = events.filter(event => event.type === 'noteOn').map(event => event.note);
    assert.equal(notes.length, 32);
    assert.ok(notes.every(note => c.includes(note)));
    if (mode === 5) assert.ok(notes.slice(1).every((note, i) => Math.abs(c.indexOf(note) - c.indexOf(notes[i])) <= 1));
    if (mode === 6) assert.deepEqual(notes.slice(0, 16), notes.slice(16));
  }
});
