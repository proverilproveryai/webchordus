import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiOutput } from '../src/midi.ts';
import { defaultRetrigger, drumNote } from '../src/padboard.ts';
import { WebPads, nextHit, padVelocity } from '../src/web-pads.ts';

test('Padboard divisions, triplets and masks repeat on the native grid', () => {
  for (const [index, gap] of [1, .5, .25, .125, .0625, 1 / 3, 1 / 6].entries()) {
    assert.equal(nextHit(index, .001), gap);
    assert.equal(nextHit(index, gap), gap);
  }
  const patterns = [[1,4,7,9,12,15], [1,5,9,11,13,14,15,16], [1,3,4,9,12,14,16]];
  for (const [index, expected] of patterns.entries()) {
    const steps = [];
    for (let b = 4; b < 8; b = nextHit(index + 7, b + .00001)) steps.push((b - 4) * 4 + 1);
    assert.deepEqual(steps, expected);
  }
  for (const velocity of [1, 2]) {
    const settings = { ...defaultRetrigger, velocity };
    assert.equal(padVelocity(settings, 36, .25), padVelocity(settings, 36, 4.25));
    assert.equal(padVelocity({ ...settings, depth: 0 }, 36, 0), 90);
  }
});

test('WebPads skips short taps, respects the gate and releases shared pitches once', () => {
  const packets: number[][] = [];
  const midi = new MidiOutput();
  midi.setRoutes({ pads: { id: 'mock', channel: 1, send: bytes => packets.push(bytes) } });
  const clock = { state: 'playing' as const, beat: .1, bpm: 120, revision: 1 };
  const pads = new WebPads(midi, { read: () => clock }, () => {});
  const down = { pressed: true, pitches: [36], pad: 1, drum: true } as const;
  const up = { pressed: false, pad: 1 } as const;
  pads.configureRetrigger({ ...defaultRetrigger, enabled: true });
  pads.playPad(down);
  pads.playPad(up);
  clock.beat = .25;
  pads.update(clock);
  assert.deepEqual(packets, []);
  pads.playPad(down);
  pads.update(clock);
  clock.beat = .39;
  pads.update(clock);
  pads.configureRetrigger(defaultRetrigger);
  pads.playPad(up);
  assert.deepEqual(packets, [[144, 36, 90], [128, 36, 0]]);
  pads.playPad({ ...down, drum: false });
  pads.playPad({ ...down, drum: false, pad: 2 });
  pads.playPad(up);
  assert.equal(packets.length, 3);
  pads.playPad({ ...up, pad: 2 });
  assert.equal(packets.length, 4);
});

test('Drum map preserves quadrant order and octave offsets across the full range', () => {
  const rows = [
    [80,81,82,83,96,97,98,99],
    [76,77,78,79,92,93,94,95],
    [72,73,74,75,88,89,90,91],
    [68,69,70,71,84,85,86,87],
    [48,49,50,51,64,65,66,67],
    [44,45,46,47,60,61,62,63],
    [40,41,42,43,56,57,58,59],
    [36,37,38,39,52,53,54,55],
  ];
  for (let octave = -2; octave <= 8; octave++) {
    rows.flat().forEach((note, position) => {
      assert.equal(drumNote(position, octave), note + 12 * (octave - 1));
    });
  }
});

test('Free sixteenth cycles keep phase across bars and skip stale steps', () => {
  const fixtures = [
    [10, 5, [0,3]], [11, 7, [0,2,4]], [12, 7, [0,3,5]],
    [7, 8, [0,3,6]], [13, 8, [0,3,5]], [14, 8, [0,2,5]],
    [15, 10, [0,3,6,8]], [16, 10, [0,3,5,8]], [17, 12, [0,3,6,8,10]],
    [18, 16, [0,3,6,9,12]], [19, 16, [0,3,6,8,11,13]],
  ] as const;
  for (const [id, length, hits] of fixtures) {
    for (let step = 0; step < 128; step++) {
      let expected = step;
      while (!hits.some(hit => hit === expected % length)) expected++;
      assert.equal(nextHit(id, step / 4), expected / 4);
      if (step > 0) assert.equal(nextHit(id, (step - .5) / 4), expected / 4);
    }
  }
});

test('BPM scales gate time, pattern switches do not double a shared onset', () => {
  const midi = new MidiOutput();
  const events: number[] = [];
  midi.setRoutes({ pads: { id: 'test', channel: 1, send: bytes => events.push(bytes[0]) } });
  const clock = { state: 'playing' as const, beat: 0, bpm: 120, revision: 1 };
  const pads = new WebPads(midi, { read: () => clock }, () => {});
  const choose = (rhythm: number) => pads.configureRetrigger({ ...defaultRetrigger, enabled: true, rhythm });
  choose(11);
  pads.playPad({ pressed: true, pitches: [36], pad: 1, drum: true });
  for (const bpm of [120, 90]) {
    clock.bpm = bpm;
    const before = performance.now();
    const due = pads.update(clock);
    const gate = .5 * .55 * 60000 / bpm;
    assert.ok(due >= before + gate && due <= performance.now() + gate);
  }
  choose(12);
  pads.update(clock);
  assert.deepEqual(events, [144]);
  clock.beat = .5;
  pads.update(clock);
  assert.deepEqual(events, [144, 128]);
  clock.beat = .75;
  pads.update(clock);
  clock.beat = 10;
  pads.update(clock);
  assert.deepEqual(events, [144, 128, 144, 128]);
});

test('Chord repeats are simultaneous and shared pitches re-attack even with a late gate', () => {
  const midi = new MidiOutput();
  const packets: number[][] = [];
  midi.setRoutes({ pads: { id: 'mock', channel: 1, send: bytes => packets.push(bytes) } });
  const clock = { state: 'playing' as const, beat: 0, bpm: 120, revision: 1 };
  const pads = new WebPads(midi, { read: () => clock }, () => {});
  pads.configureRetrigger({ ...defaultRetrigger, enabled: true, velocity: 2 });
  const chord = { pressed: true, drum: false, pad: 1, pitches: [60,64,67] } as const;
  pads.playPad(chord);
  pads.playPad({ ...chord, pad: 2, pitches: [64,67,71] });
  pads.playPad({ ...chord, pad: 3, pitches: [60] });
  pads.update(clock);
  assert.deepEqual(packets.map(p => p[1]), [60,64,67,71]);
  assert.equal(new Set(packets.slice(0,3).map(p => p[2])).size, 1);
  // No update between attacks. All old owners must release before the next Note On.
  clock.beat = .25;
  pads.update(clock);
  assert.deepEqual(packets.slice(4).map(p => p[0]), [128,128,128,128,144,144,144,144]);
  pads.playPad({ pressed: false, pad: 1 });
  assert.equal(packets.length, 12);
  pads.playPad({ pressed: false, pad: 2 });
  assert.deepEqual(packets.slice(12).map(p => p[1]), [64,67,71]);
  clock.beat = .5;
  pads.update(clock);
  pads.playPad({ pressed: false, pad: 3 });
  assert.deepEqual(packets.slice(15).map(p => p.slice(0,2)), [[128,60],[144,60],[128,60]]);
  assert.equal(pads.active, false);
});
