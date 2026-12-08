import { createStereoChorus } from './chorus.ts';
import { createStereoPhaser } from './phaser.ts';
import { createTailLimiter, effectGains } from './effect-mix.ts';
import type { loadFaustEffect } from './faust-audio.ts';

export const INSERT_EFFECTS = {
  bypass: 'Обход',
  overdrive: 'Overdrive',
  chorus: 'Chorus',
  phaser: 'Stereo Phaser',
  shimmer: 'Shimmer',
  saturator: 'Saturator',
  'auto-wah': 'Auto-Wah',
  'tape-stop': 'Tape Stop',
  'granular-freeze': 'Granular Freeze',
};
export type InsertEffect = keyof typeof INSERT_EFFECTS;
export type InsertStatus = 'ready' | 'loading' | 'error';

export const INSERT_DEFAULTS = {
  overdrive: { drive: 35, mix: 75 },
  chorus: { rate: 0.7, depth: 35, mix: 30 },
  phaser: { rate: 0.22, depth: 55, mix: 40 },
  shimmer: { feedback: 35, level: 25 },
  saturator: { drive: 25, mix: 50 },
  'auto-wah': { sensitivity: 50, depth: 65, mix: 50 },
  'tape-stop': { time: 480 },
  'granular-freeze': { grain: 60, mix: 50 },
};

export function createInsertSettings() {
  return { type: 'bypass' as InsertEffect, ...structuredClone(INSERT_DEFAULTS) };
}

export type InsertSettings = ReturnType<typeof createInsertSettings>;
type EffectFactory = Awaited<ReturnType<typeof loadFaustEffect>>;
const FAUST_INSERTS = ['shimmer', 'auto-wah', 'tape-stop', 'granular-freeze'] as const;
export type FaustInsert = (typeof FAUST_INSERTS)[number];
export function isFaustInsert(effect: InsertEffect): effect is FaustInsert {
  return FAUST_INSERTS.some(kind => kind === effect);
}
export type CreateFaustInsertNode = (effect: FaustInsert) => ReturnType<EffectFactory>;

type Processor = {
  input: AudioNode;
  output: AudioNode;
  update(settings: InsertSettings, held: boolean): number;
  dispose?(): void;
};

const FADE = 0.015;
const SETTLE_MS = 140;

function createDrive(context: AudioContext, kind: 'overdrive' | 'saturator'): Processor {
  const input = context.createGain();
  const shaper = context.createWaveShaper();
  const output = context.createGain();
  const saturator = kind === 'saturator';
  shaper.oversample = '2x';
  shaper.curve = Float32Array.from({ length: 2049 }, (_, index) => {
    const sample = 2 * (index / 1024 - 1);
    if (!saturator) return Math.tanh(sample);
    const amplitude = Math.abs(sample);
    const knee = 0.42;
    return amplitude < knee ? sample
      : Math.sign(sample) * (knee + (1 - knee) * Math.tanh((amplitude - knee) / (1 - knee)));
  });
  input.connect(shaper).connect(output);

  return {
    input, output,
    update(settings) {
      const { drive, mix } = settings[kind];
      const now = context.currentTime;
      const boost = 1 + 1.6 * drive / 100;
      input.gain.setTargetAtTime(saturator ? boost / 2 : 0.5 + drive / 25, now, FADE);
      output.gain.setTargetAtTime(saturator ? 1 / boost : 0.75, now, FADE);
      return mix;
    },
  };
}

function createChorus(context: AudioContext): Processor {
  const effect = createStereoChorus(context);
  return {
    ...effect,
    update({ chorus }) {
      effect.update(chorus.rate, chorus.depth / 100);
      return chorus.mix;
    },
  };
}

function createFaustInsert(
  context: AudioContext, kind: FaustInsert, node: Awaited<ReturnType<CreateFaustInsertNode>>,
): Processor {
  const input = context.createGain();
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  input.connect(node);
  const output = kind === 'shimmer' ? node.connect(createTailLimiter(context)) : node;
  const set = (key: string, value: number) => node.setParamValue('/webchordus-' + kind + '/' + key, value);
  let started = kind !== 'shimmer';
  if (started) node.start();
  return {
    input, output,
    update(settings, held) {
      switch (kind) {
        case 'shimmer': {
          const { feedback, level } = settings.shimmer;
          set('feedback', feedback / 100);
          if (level > 0 && !started) {
            node.start();
            started = true;
          }
          return level;
        }
        case 'auto-wah': {
          const { sensitivity, depth, mix } = settings[kind];
          set('sensitivity', sensitivity / 100);
          set('depth', depth / 100);
          return mix;
        }
        case 'tape-stop':
          set('time', settings[kind].time / 1000);
          set('stop', Number(held));
          return 100;
        case 'granular-freeze':
          set('grain', settings[kind].grain / 1000);
          set('freeze', Number(held));
          return settings[kind].mix;
      }
    },
    dispose() {
      input.disconnect();
      node.disconnect();
      node.destroy();
    },
  };
}

export function createInsertStage(
  context: AudioContext, input: AudioNode, createNode: CreateFaustInsertNode, stateChanged: () => void,
) {
  const output = context.createGain();
  const dry = context.createGain();
  input.connect(dry).connect(output);
  let current: { processor: Processor; wet: GainNode } | undefined;
  let kind: InsertEffect = 'bypass';
  let status: InsertStatus = 'ready';
  let revision = 0;
  let held = false;
  let settings = createInsertSettings();

  function setStatus(next: InsertStatus): void {
    if (status === next) return;
    status = next;
    stateChanged();
  }

  function updateMix(): void {
    const now = context.currentTime;
    const percent = current?.processor.update(settings, held) ?? 0;
    const gains = effectGains(kind === 'shimmer' || kind === 'granular-freeze' ? 'additive' : 'crossfade', percent);
    current?.wet.gain.setTargetAtTime(gains.wet, now, FADE);
    dry.gain.setTargetAtTime(gains.dry, now, FADE);
  }

  function attach(processor: Processor): void {
    const wet = context.createGain();
    wet.gain.value = 0;
    input.connect(processor.input);
    processor.output.connect(wet).connect(output);
    current = { processor, wet };
    updateMix();
  }

  function detach(): void {
    const previous = current;
    if (!previous) return;
    current = undefined;
    previous.wet.gain.setTargetAtTime(0, context.currentTime, FADE);
    window.setTimeout(() => {
      input.disconnect(previous.processor.input);
      previous.processor.output.disconnect(previous.wet);
      previous.wet.disconnect();
      previous.processor.dispose?.();
    }, SETTLE_MS);
  }

  async function loadInsert(effect: FaustInsert, request: number): Promise<void> {
    setStatus('loading');
    try {
      const node = await createNode(effect);
      if (request !== revision || context.state === 'closed') {
        node.destroy();
        return;
      }
      attach(createFaustInsert(context, effect, node));
      setStatus('ready');
    } catch {
      if (request === revision && context.state !== 'closed') setStatus('error');
    }
  }

  return {
    output,
    get status(): InsertStatus { return status; },
    setHeld(active: boolean) {
      if (held === active) return;
      held = active;
      updateMix();
    },
    update(next: InsertSettings) {
      settings = next;
      if (kind === next.type) {
        updateMix();
        return;
      }
      kind = next.type;
      revision++;
      detach();
      if (isFaustInsert(kind)) {
        updateMix();
        void loadInsert(kind, revision);
        return;
      }
      switch (kind) {
        case 'chorus':
          attach(createChorus(context));
          break;
        case 'phaser': {
          const effect = createStereoPhaser(context);
          attach({
            ...effect,
            update({ phaser }) {
              effect.update(phaser.rate, phaser.depth / 100);
              return phaser.mix;
            },
          });
          break;
        }
        case 'overdrive':
        case 'saturator':
          attach(createDrive(context, kind));
          break;
        case 'bypass':
          updateMix();
          break;
      }
      setStatus('ready');
    },
  };
}
