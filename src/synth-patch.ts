import type { VoiceParameters } from './faust-audio.ts';
import type { PlayingWindow } from './instrument.ts';

export const ADDITIONAL_MODELS = ['guitar', 'harpsichord', 'vintage-poly', 'dub-resonator', 'nocturne'] as const;
export const MODELS = ['classic', 'sine', 'triangle', ...ADDITIONAL_MODELS] as const;
export type SynthModel = (typeof MODELS)[number];
export type AdditionalModel = (typeof ADDITIONAL_MODELS)[number];
export function isAdditionalModel(model: SynthModel): model is AdditionalModel {
  return ADDITIONAL_MODELS.some(candidate => candidate === model);
}
export type SynthSlot = 'A' | 'B';
export const SYNTH_SLOTS = ['A', 'B'] as const;

export type Envelope = { attack: number; decay: number; sustain: number; release: number };

const baseEnvelopes = {
  classic: { attack: 12, decay: 120, sustain: 60, release: 160 },
  sine: { attack: 12, decay: 120, sustain: 75, release: 180 },
  triangle: { attack: 8, decay: 140, sustain: 55, release: 180 },
  guitar: { attack: 7, decay: 220, sustain: 38, release: 500 },
  harpsichord: { attack: 3, decay: 280, sustain: 18, release: 110 },
  'vintage-poly': { attack: 32, decay: 260, sustain: 70, release: 430 },
  'dub-resonator': { attack: 8, decay: 165, sustain: 62, release: 420 },
} satisfies Record<Exclude<SynthModel, 'nocturne'>, Envelope>;

export function defaultEnvelope(model: SynthModel, part: PlayingWindow): Envelope {
  if (model === 'nocturne') {
    return part === 'upper'
      ? { attack: 320, decay: 360, sustain: 75, release: 1500 }
      : { attack: 6, decay: 80, sustain: 18, release: 100 };
  }
  const { attack, decay, sustain, release } = baseEnvelopes[model];
  return part === 'upper'
    ? { attack, decay, sustain: Math.max(64, sustain), release: Math.max(850, release) }
    : { attack: Math.min(8, attack), decay: Math.min(90, decay), sustain: Math.min(20, sustain), release: Math.min(110, release) };
}

function createEnvelopes(part: PlayingWindow): Record<SynthModel, Envelope> {
  return Object.fromEntries(MODELS.map(model => [model, defaultEnvelope(model, part)])) as Record<SynthModel, Envelope>;
}

export const SYNTH_MODULATION = {
  classic: { vibrato: 0, chorus: 0 },
  sine: { vibrato: 0, chorus: 0 },
  triangle: { vibrato: 0, chorus: 0 },
  guitar: { vibrato: 0, drive: 60 },
  harpsichord: { octaveRegister: 30, pluck: 45 },
  'vintage-poly': { pwm: 40, sub: 22, chorus: 45 },
  'dub-resonator': { strike: 35, damp: 45, ring: 42 },
  nocturne: { spread: 48, bloom: 55, tone: 45 },
};

export function createPatch() {
  return {
    model: 'classic' as SynthModel,
    pitch: 0,
    envelopes: { upper: createEnvelopes('upper'), lower: createEnvelopes('lower') },
    modulation: structuredClone(SYNTH_MODULATION),
  };
}

export type SynthPatch = ReturnType<typeof createPatch>;
export type VoiceShape = { parameters: VoiceParameters; envelope: Envelope; tail: number; minimum: number };

export function voiceShape(patch: SynthPatch, part: PlayingWindow): VoiceShape {
  const { model } = patch;
  const envelope = { ...patch.envelopes[part][model] };
  const attack = envelope.attack / 1000;
  const decay = envelope.decay / 1000;
  const release = envelope.release / 1000;
  const modulation = patch.modulation;
  let tone: VoiceParameters;
  switch (model) {
    case 'harpsichord':
      tone = {
        octaveRegister: modulation.harpsichord.octaveRegister / 100,
        pluck: modulation.harpsichord.pluck / 100,
      };
      break;
    case 'vintage-poly':
      tone = { pwm: modulation[model].pwm / 100, sub: modulation[model].sub / 100 };
      break;
    case 'dub-resonator': {
      const { strike, damp, ring } = modulation[model];
      tone = { strike: strike / 100, damp: damp / 100, ring: ring / 100 };
      break;
    }
    case 'nocturne': {
      const { spread, bloom, tone: cutoff } = modulation[model];
      tone = { spread: spread / 100, bloom: bloom / 100, tone: cutoff / 100 };
      break;
    }
    default:
      tone = { vibrato: modulation[model].vibrato / 100 };
  }
  return {
    parameters: {
      waveform: MODELS.indexOf(model),
      attack, decay, release,
      sustain: envelope.sustain / 100,
      ...tone,
    },
    envelope,
    minimum: attack + decay,
    tail: release,
  };
}
