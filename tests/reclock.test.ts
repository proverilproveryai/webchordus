import assert from 'node:assert/strict';
import test from 'node:test';
import { createReclock, reclockFrequency } from '../src/reclock.ts';

const sampleRate = 48_000;

function render(clock: number, decay: number, seconds: number, sustained = false) {
  const dsp = createReclock(sampleRate);
  dsp.configure(clock, decay);
  const left = new Float32Array(sampleRate * seconds);
  const right = new Float32Array(left.length);
  const input = new Float32Array(left.length);
  for (let i = sampleRate * 0.3; i < (sustained ? input.length : sampleRate * 0.32); i++) {
    input[i] = Math.sin(i * 0.08) * 0.8;
  }
  for (let i = 0; i < input.length; i += 512) {
    const end = i + 512;
    dsp.process(input.subarray(i, end), undefined, left.subarray(i, end), right.subarray(i, end));
  }
  return { left, right };
}

function energy(samples: Float32Array, from: number, to: number) {
  return samples.subarray(from * sampleRate, to * sampleRate).reduce((sum, value) => sum + value * value, 0);
}

test('slower Reclock holds samples and keeps a bounded onset and tail in real time', () => {
  assert.equal(reclockFrequency(0, sampleRate), 500);
  assert.equal(reclockFrequency(100, sampleRate), sampleRate);
  const full = render(100, 0.6, 4);
  const slow = render(20, 0.6, 4);
  const onset = (samples: Float32Array) => samples.findIndex(value => Math.abs(value) > 0.001) / sampleRate;
  assert.ok(onset(full.left) > 0.32 && onset(full.left) < 0.35);
  assert.ok(onset(slow.left) > 0.34 && onset(slow.left) < 0.45);
  assert.ok(energy(slow.left, 0.35, 0.8) > 0.1);
  assert.ok(energy(slow.left, 1, 4) < 1e-4);
  assert.ok(energy(full.left, 1, 4) < 1e-4);
  const segment = slow.left.subarray(sampleRate * 0.4, sampleRate * 0.8);
  const held = segment.filter((value, i) => value !== 0 && value === segment[i - 1]).length;
  assert.ok(held / segment.filter(value => value !== 0).length > 0.9);
  assert.notDeepEqual(slow.left, slow.right);
});

test('maximum Reclock decay remains bounded with sustained input at both clock extremes', () => {
  for (const clock of [0, 100]) {
    const stereo = render(clock, 6, 8, true);
    for (const samples of Object.values(stereo)) {
      assert.ok(samples.every(value => Number.isFinite(value) && Math.abs(value) < 4));
      assert.ok(energy(samples, 5, 8) > 1);
    }
  }
});
