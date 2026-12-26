import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiOutput } from '../src/midi.ts';
import { defaultRetrigger } from '../src/padboard.ts';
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
