import assert from 'node:assert/strict';
import test from 'node:test';
import { BlockParameterQueue, FAUST_VOICES, type VoiceParameters } from '../src/faust-audio.ts';
import { FaustVoiceBank } from '../src/faust-voices.ts';
import { createPatch, MODELS, voiceShape } from '../src/synth-patch.ts';
import { delaySeconds } from '../src/effects.ts';
import type { NoteEvent } from '../src/instrument.ts';

const attack = (voice: string, note = 60): Extract<NoteEvent, { type: 'noteOn' }> =>
  ({ type: 'noteOn', window: 'upper', voice, note, velocity: 90, timbre: 'harp' });
const shape = voiceShape(createPatch('A'));

function fixture(blockDuration = 0) {
  const writes: Array<{ voice: number; values: VoiceParameters; at: number }> = [];
  const cuts: Array<[number, number]> = [];
  const bank = new FaustVoiceBank({
    blockDuration,
    setPerformance: () => {},
    write: (voice, values, at) => writes.push({ voice, values, at }),
    cancel: (voice, at) => cuts.push([voice, at]),
  });
  return { bank, writes, cuts };
}

test('the fallback applies due writes in order and removes cancelled voice writes', () => {
  const queue = new BlockParameterQueue();
  const values: number[] = [];
  for (const [voice, at, level] of [[0, 3, 5], [1, 2, 2], [0, 2, 3], [0, 2, 4], [1, 1, 1]]) {
    queue.add({ voice, at, values: { level } });
  }
  queue.flush(1, event => values.push(event.values.level!));
  queue.cancel(1);
  queue.flush(2, event => values.push(event.values.level!));
  assert.deepEqual(values, [1, 3, 4]);
  queue.flush(3, event => values.push(event.values.level!));
  assert.deepEqual(values, [1, 3, 4, 5]);
});

test('arp gates last at least one audio block and cancel at the current audio time', () => {
  const block = 512 / 48000;
  const { bank, writes, cuts } = fixture(block);
  const { cancel } = bank.schedule(attack('arp'), 1, 1.03, 1.035, { ...shape, minimum: 0 });
  assert.equal(writes[0].at, 1.03);
  assert.deepEqual(writes[1], { voice: 0, values: { gate: 0 }, at: 1.03 + block });
  cancel(1.015);
  assert.deepEqual(cuts, [[0, 1.015]]);
  assert.ok(writes[0].values.frequency! > 261 && writes[0].values.frequency! < 262);
});

test('a full bank steals the oldest releasing voice and ignores cancellation from its old owner', () => {
  const { bank, writes, cuts } = fixture();
  for (let index = 0; index < FAUST_VOICES - 1; index++) bank.attack(attack(String(index)), index * .001, 0, shape);
  const { cancel } = bank.schedule(attack('arp'), .016, .016, .05, { ...shape, minimum: 0 });
  bank.attack(attack('new'), .055, 0, shape);
  assert.deepEqual(cuts, [[15, .055]]);
  const latest = writes.at(-1)!;
  assert.equal(latest.voice, 15);
  assert.equal(latest.at, .055 + .005);
  cancel(.056);
  assert.deepEqual(cuts, [[15, .055]]);
});

test('fading slot reuse waits for a full fallback block and future starts stay cancellable', () => {
  const block = 512 / 48000;
  const { bank, writes, cuts } = fixture(block);
  for (let index = 0; index < FAUST_VOICES; index++) bank.attack(attack(String(index)), 0, 0, shape);
  bank.silence(1);
  bank.attack(attack('after fade'), 1, 0, shape);
  assert.equal(writes.at(-1)?.at, 1 + .005 + block);
  const { cancel } = bank.schedule(attack('future'), 2, 2.2, 2.25, shape);
  cancel(2.05);
  const voice = cuts.at(-1)![0];
  bank.attack(attack('immediate'), 2.05, 0, shape);
  assert.equal(writes.at(-1)?.voice, voice);
  assert.equal(writes.at(-1)?.at, 2.05);
});

test('effect delay maps clock divisions to seconds and stays inside the DSP buffer', () => {
  assert.equal(delaySeconds(0.75, 120), 0.375);
  assert.equal(delaySeconds(0.75, 60), 0.75);
  assert.equal(delaySeconds(1, 30), 2);
  assert.equal(delaySeconds(1, 10), 3);
});

test('a full held bank steals the oldest active voice and silence clears the other slots', () => {
  const { bank, writes, cuts } = fixture();
  for (let index = 0; index < FAUST_VOICES; index++) bank.attack(attack(String(index)), index * .001, 0, shape);
  bank.attack(attack('new'), .04, 0, shape);
  bank.releaseHeld('0', .04);
  assert.deepEqual(cuts, [[0, .04]]);
  assert.equal(writes.at(-1)?.values.gate, 1);
  bank.silence(.05);
  assert.equal(cuts.filter(([, time]) => time === .05).length, FAUST_VOICES);
});

test('short taps and arpeggiator gates complete attack and decay for every model', () => {
  for (const model of MODELS) {
    const chord = voiceShape({ ...createPatch('A'), model });
    const pluck = voiceShape({ ...createPatch('B'), model });
    const { bank, writes, cuts } = fixture();
    bank.attack(attack('tap'), 1, 0, chord);
    bank.releaseHeld('tap', 1.001);
    bank.attack(attack('tap'), 1.002, 0, chord);
    bank.releaseHeld('tap', 1.9);
    bank.schedule(attack('arp'), 2, 2.02, 2.025, pluck);
    assert.deepEqual(writes.filter(write => write.values.gate === 0).map(write => write.at),
      [1 + chord.minimum, 1.9, 2.02 + pluck.minimum]);
    const attacks = writes.filter(write => write.values.gate === 1);
    assert.notEqual(attacks[0].voice, attacks[1].voice, 'Repeating a tap leaves its previous envelope intact');
    assert.equal(writes[2].at, 1 + chord.minimum + chord.tail);
    assert.ok(chord.tail >= .85 && pluck.tail <= .11);
    assert.deepEqual(cuts, []);
  }
});

test('each channel starts with its own ADSR and stores it per model', () => {
  const a = createPatch('A');
  const b = createPatch('B');
  a.model = b.model = 'nocturne';
  const playing = voiceShape(a);
  a.envelopes.nocturne.release = 1220;
  assert.equal(playing.tail, 1.5);
  assert.equal(voiceShape(a).tail, 1.22);
  assert.equal(voiceShape(b).tail, .1);
  a.model = 'classic';
  assert.equal(voiceShape(a).tail, .85);
});

test('Chord repeats finish before reuse without changing the saved patch', () => {
  for (const model of ['classic', 'vintage-poly'] as const) {
    for (const block of [128/48000, 512/48000]) {
      for (const division of [8,16,32,64]) {
        const patch = createPatch('A');
        patch.model = model;
        const original = voiceShape(patch);
        const {bank,cuts,writes} = fixture(block);
        const period = 2/ division;
        for (let step=0; step<32; step++) {
          const now = step*period;
          for (let i=0; i<12; i++) {
            const voice = bank.repeat(attack(String(i)), now, period, original);
            assert.ok(voice.freeAt <= now + period);
            assert.ok(voice.releaseAt > voice.startedAt);
            assert.equal(writes.at(-1)?.values.gate,0);
          }
          for (let i=0; i<12; i++) bank.releaseHeld(String(i),now+period*.55);
        }
        assert.equal(cuts.length,0);
        assert.deepEqual(original,voiceShape(patch));
      }
    }
  }
});
