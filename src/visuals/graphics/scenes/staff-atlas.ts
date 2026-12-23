import { pitchEnergy } from '../state.ts';
import { chordRoot, phaseOf, pitchClass, type Scene } from './types.ts';

export const staffAtlas: Scene = {
  title: 'Atlas',
  legend: 'Интервалы',
  background: 2,
  smooth: true,
  draw(drawing, { width, height, beat, motion, now, state }) {
    const inset = Math.min(32, width * .09);
    const span = width - inset * 2;
    const staffTop = height * .28;
    const staffHeight = height * .52;
    const level = (pitch: number) => staffTop + staffHeight * (1 - pitch / 11);
    for (let line = 0; line < 5; line++) {
      const y = staffTop + staffHeight * line / 4;
      drawing.line(inset, y, width - inset, y, 1, 0, line === 2 ? .25 : .16);
    }

    const rulerY = height * .14;
    if (motion && state.clock.snapshot.state === 'playing') {
      const x = inset + phaseOf(beat) * span;
      drawing.line(x, rulerY - 5, x, rulerY + 5, 2, 1);
    }

    const chord = new Set(state.harmony.chord.map(pitchClass));
    const root = chordRoot(state.harmony);
    const energy = pitchEnergy(state);
    const radius = Math.max(2.2, Math.min(5.5, height * .026));
    for (let pitch = 0; pitch < 12; pitch++) {
      const x = inset + span * (.25 + .5 * pitch / 11);
      const y = level(pitch);
      const size = pitch === root ? radius * 1.25 : radius;
      if (chord.has(pitch)) drawing.ring(x, y, size + 1, pitch === root ? 1 : 0, .8);
      if (energy[pitch]) drawing.disk(x, y, size, 1);
      const attack = state.pitchAttacks[pitch];
      if (!motion || !attack) continue;
      const phase = (now - attack.at) / 200;
      if (phase >= 0 && phase < 1) {
        drawing.ring(x, y, size + 2 + phase * (5 + attack.velocity / 18), 1, .7 * (1 - phase));
      }
    }
  },
};
