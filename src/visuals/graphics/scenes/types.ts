import type { GraphicsState } from '../state.ts';
import type { Drawing, Ink } from '../drawing.ts';
import { CHORDS, type Harmony } from '../../../instrument.ts';

export type SceneId = 'atlas' | 'score' | 'raster';
export type SceneFrame = {
  width: number;
  height: number;
  beat: number;
  motion: boolean;
  now: number;
  state: GraphicsState;
};

export type Scene = {
  title: string;
  legend: string;
  background: Ink;
  smooth?: boolean;
  draw: (drawing: Drawing, frame: SceneFrame) => void;
};

export const pitchClass = (note: number) => ((note % 12) + 12) % 12;
export const phaseOf = (beat: number) => beat - Math.floor(beat);
export const chordRoot = (harmony: Harmony) => pitchClass(harmony.chord[1] - CHORDS[harmony.mask].offsets[1]);
