import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OrbitJog } from '../src/orbit-jog.ts';

test('jog tracks signed angles through the wrap, without jumps at grab or at the spindle', () => {
  const jog = new OrbitJog();
  const a = 179 * Math.PI / 180;
  const x = 200 * Math.cos(a), y = 200 * Math.sin(a);
  jog.grab(1, x, y, 0);
  assert.equal(jog.angle, 0);
  jog.move(1, x, -y, 16);
  assert.ok(Math.abs(jog.angle - Math.PI / 90) < 1e-8);
  jog.move(1, x, y, 32);
  assert.equal(jog.angle, 0);
  jog.move(1, 0, 0, 48);
  jog.move(1, 200, 0, 64);
  assert.equal(jog.angle, 0);
  jog.move(1, 200, -1, 80);
  jog.move(1, 200, 1, 96);
  assert.ok(jog.angle > 0 && jog.angle < .01);
});

test('holding the jog freezes its drive, reversing changes inertia and re-grab stops it', () => {
  const jog = new OrbitJog();
  jog.grab(1, 100, 0, 0);
  jog.move(1, 0, 100, 20);
  jog.advance(.016);
  assert.equal(jog.time, 0);
  assert.ok(jog.inner > 0 && jog.inner < jog.follower && jog.follower < jog.angle);
  jog.move(2, 0, -100, 30);
  assert.equal(jog.angle, Math.PI/2);
  jog.move(1, 100, 0, 40);
  jog.release(1, 41);
  jog.advance(.016);
  assert.ok(jog.angle < 0 && jog.time > 0);
  const angle = jog.angle;
  jog.grab(2, -100, 20, 60);
  jog.advance(.05);
  assert.equal(jog.angle, angle);
  jog.move(2, -100, 0, 80);
  jog.release(2, 200);
  const stopped = jog.angle;
  jog.advance(.05);
  assert.equal(jog.angle, stopped);
});
