import assert from 'node:assert/strict';
import test from 'node:test';
import { createDrawing, type Primitive } from '../src/visuals/graphics/drawing.ts';
import { staffAtlas } from '../src/visuals/graphics/scenes/staff-atlas.ts';
import { createPerformanceState } from '../src/visuals/graphics/state.ts';

test('staff Atlas draws five lines, active pitches, short impulses, and one transport marker', () => {
  const performance = createPerformanceState();
  performance.accept({ type: 'notes', at: 100, notes: [60, 64].map(note => ({
    type: 'noteOn', note, velocity: 90, window: 'upper', timbre: 'chord', voice: String(note),
  })) });
  const state = performance.read();
  const drawAt = (motion: boolean, elapsed: number, playing = false) => {
    const shapes: Primitive[] = [];
    staffAtlas.draw(createDrawing(shape => shapes.push(shape)), {
      width: 280, height: 140, beat: .5, motion, now: performanceOrigin + elapsed,
      state: playing ? { ...state, clock: { at: 0, snapshot: { state: 'playing', beat: .5, bpm: 120, revision: 1 } } } : state,
    });
    return shapes;
  };
  const performanceOrigin = globalThis.performance.timeOrigin;
  const still = drawAt(false, 130);
  assert.equal(still.filter(shape => shape.shape === 0).length, 5);
  assert.equal(still.filter(shape => shape.shape === 1).length, 2);
  const attack = drawAt(true, 130);
  assert.equal(attack.filter(shape => shape.shape === 2).length, still.filter(shape => shape.shape === 2).length + 2);
  assert.deepEqual(drawAt(true, 400), still);
  assert.equal(drawAt(true, 400, true).filter(shape => shape.shape === 0).length, 6);
  assert.deepEqual(drawAt(false, 400, true), still);
});
