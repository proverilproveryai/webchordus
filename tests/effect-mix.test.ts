import assert from 'node:assert/strict';
import test from 'node:test';
import { effectGains } from '../src/effect-mix.ts';
import { EffectsBus } from '../src/effects.ts';

test('additive returns preserve direct gain and inserts can crossfade', () => {
  assert.deepEqual(effectGains('additive', 0), { dry: 1, wet: 0 });
  assert.deepEqual(effectGains('additive', 50), { dry: 1, wet: 0.3 });
  assert.deepEqual(effectGains('additive', 100), { dry: 1, wet: 0.6 });
  assert.deepEqual(effectGains('crossfade', 50), { dry: 0.5, wet: 0.5 });
  assert.deepEqual(effectGains('crossfade', 100), { dry: 0, wet: 1 });
});

test('each effect keeps separate parameters per insert and channel', () => {
  const { A, B } = new EffectsBus().settings;
  const slot = A.inserts.FX1;
  slot.type = 'shimmer';
  slot.shimmer.level = 88;
  slot.type = 'chorus';
  assert.equal(slot.chorus.mix, 30);
  slot.chorus.mix = 82;
  slot.type = 'shimmer';
  assert.equal(slot.shimmer.level, 88);
  assert.equal(A.inserts.FX3.shimmer.level, 25);
  assert.equal(B.inserts.FX1.shimmer.level, 25);
  assert.equal(B.inserts.FX1.chorus.mix, 30);
});
