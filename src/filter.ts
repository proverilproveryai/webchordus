export const FILTER_TYPES = ['bypass', 'lowpass', 'lowpass4', 'bandpass', 'highpass'] as const;
export const LFO_WAVES = ['sine', 'triangle', 'sawtooth', 'square'] as const;
export const LFO_BEATS = [0.25, 0.5, 1, 2, 4, 8] as const;
export const LFO_DEPTHS = [0, 100, 200, 300, 600, 1200, 2400] as const;
export const FILTER_MIN = 20;
export const FILTER_MAX = 18_000;

export type FilterSettings = {
  type: typeof FILTER_TYPES[number];
  frequency: number;
  resonance: number;
  wave: typeof LFO_WAVES[number];
  depth: typeof LFO_DEPTHS[number];
  beats: typeof LFO_BEATS[number];
};

export const FILTER_DEFAULTS: Readonly<FilterSettings> = {
  type: 'lowpass', frequency: 12_000, resonance: -3, wave: 'sine', depth: 0, beats: 2,
};

export const cutoffLimit = (sampleRate: number) => Math.min(FILTER_MAX, sampleRate * 0.45);
export const filterRate = (settings: FilterSettings, bpm: number) => bpm / (60 * settings.beats);

export function filterSweep(settings: FilterSettings, sampleRate: number) {
  const max = cutoffLimit(sampleRate);
  const center = Math.min(max, Math.max(FILTER_MIN, settings.frequency));
  const depth = Math.min(settings.depth, 1200 * Math.log2(Math.min(center / FILTER_MIN, max / center)));
  return { center, depth, min: center * 2 ** (-depth / 1200), max: center * 2 ** (depth / 1200) };
}

const filterStages = {
  lowpass: ['lowpass'],
  lowpass4: ['lowpass', 'lowpass'],
  bandpass: ['bandpass'],
  highpass: ['highpass'],
} as const;
type WetFilter = keyof typeof filterStages;

function linearQ(type: WetFilter, resonance: number, stage: number): number {
  if (type !== 'lowpass4') return 10 ** (resonance / 20);
  // The two Q values form a fourth-order Butterworth lowpass at the default resonance.
  const butterworthQ = [0.5411961, 1.306563];
  return butterworthQ[stage] * 10 ** ((resonance - FILTER_DEFAULTS.resonance) / 40);
}

export function createFilter(context: BaseAudioContext, input: AudioNode) {
  const output = context.createGain();
  const dry = context.createGain();
  input.connect(dry).connect(output);
  function branch(type: WetFilter) {
    const mix = context.createGain();
    mix.gain.value = 0;
    let tail = input;
    const nodes = filterStages[type].map(stage => {
      const node = context.createBiquadFilter();
      node.type = stage;
      tail = tail.connect(node);
      return node;
    });
    tail.connect(mix).connect(output);
    return { nodes, mix };
  }
  const filters = {
    lowpass: branch('lowpass'), lowpass4: branch('lowpass4'),
    bandpass: branch('bandpass'), highpass: branch('highpass'),
  };
  const branches = Object.entries(filters);
  let previous: FilterSettings['type'] = 'bypass';
  let oscillator: OscillatorNode | undefined;
  let amount: GainNode | undefined;

  function setRate(settings: FilterSettings, bpm: number): void {
    oscillator?.frequency.setValueAtTime(filterRate(settings, bpm), context.currentTime);
  }

  return {
    output, setRate,
    update(settings: FilterSettings, bpm: number) {
      const now = context.currentTime;
      const { type } = settings;
      const { center, depth } = filterSweep(settings, context.sampleRate);
      if (type !== 'bypass') {
        filters[type].nodes.forEach((node, stage) => {
          const q = linearQ(type, settings.resonance, stage);
          const value = node.type === 'bandpass' ? q : 20 * Math.log10(q);
          if (previous !== type) {
            node.frequency.setValueAtTime(center, now);
            node.Q.setValueAtTime(value, now);
          } else {
            node.frequency.setTargetAtTime(center, now, 0.015);
            node.Q.setTargetAtTime(value, now, 0.015);
          }
        });
      }
      if (type !== previous) {
        dry.gain.setTargetAtTime(Number(type === 'bypass'), now, 0.015);
        for (const [mode, { mix }] of branches) {
          mix.gain.setTargetAtTime(Number(type === mode), now, 0.015);
        }
        previous = type;
      }

      if (!oscillator && type !== 'bypass' && depth > 0) {
        oscillator = context.createOscillator();
        amount = context.createGain();
        amount.gain.value = 0;
        oscillator.connect(amount);
        for (const [, { nodes }] of branches) {
          for (const node of nodes) amount.connect(node.detune);
        }
        oscillator.start(now);
      }
      if (oscillator && amount) {
        oscillator.type = settings.wave;
        setRate(settings, bpm);
        amount.gain.setTargetAtTime(type === 'bypass' ? 0 : depth, now, 0.015);
      }
    },
  };
}

export function filterResponse(settings: FilterSettings, frequencies: readonly number[], sampleRate = 48_000): number[] {
  const { type, resonance } = settings;
  if (type === 'bypass') return frequencies.map(() => 0);
  const { center } = filterSweep(settings, sampleRate);
  const angle = 2 * Math.PI * center / sampleRate;
  const cos = Math.cos(angle);
  const stages = filterStages[type].map((stage, index) => ({
    stage, alpha: Math.sin(angle) / (2 * linearQ(type, resonance, index)),
  }));
  return frequencies.map(hz => {
    const w = Math.PI * Math.min(1, hz * 2 / sampleRate);
    const c = Math.cos(w);
    const s = Math.sin(w);
    let magnitude = 1;
    for (const { stage, alpha } of stages) {
      const numerator = stage === 'bandpass' ? 2 * alpha * s
        : stage === 'lowpass' ? (1 - cos) * (1 + c) : (1 + cos) * (1 - c);
      magnitude *= numerator / Math.hypot(2 * (c - cos), 2 * alpha * s);
    }
    return 20 * Math.log10(Math.max(1e-6, magnitude));
  });
}

export function lfoSample(wave: FilterSettings['wave'], phase: number): number {
  switch (wave) {
    case 'sine': return Math.sin(2 * Math.PI * phase);
    case 'triangle': return 2 / Math.PI * Math.asin(Math.sin(2 * Math.PI * phase));
    case 'square': return phase < 0.5 ? 1 : -1;
    case 'sawtooth': return phase < 0.5 ? 2 * phase : 2 * phase - 2;
  }
}
