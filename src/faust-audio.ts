import type { FaustMonoAudioWorkletNode, FaustMonoScriptProcessorNode } from '@grame/faustwasm';
import type { AdditionalModel } from './synth-patch.ts';

export const FAUST_VOICES = 16;
export const FAUST_BLOCK_SIZE = 512;

const shared = ['frequency', 'level', 'stamp', 'gate', 'cut', 'attack', 'decay', 'sustain', 'release', 'vibrato'] as const;
const classic = [...shared, 'harp', 'waveform'] as const;
const harpsichord = [...shared.filter(parameter => parameter !== 'vibrato'), 'octaveRegister', 'pluck'] as const;
const vintagePoly = [...shared.filter(parameter => parameter !== 'vibrato'), 'pwm', 'sub'] as const;
const dubResonator = [...shared.filter(parameter => parameter !== 'vibrato'), 'strike', 'damp', 'ring'] as const;
const nocturne = [...shared.filter(parameter => parameter !== 'vibrato'), 'spread', 'bloom', 'tone'] as const;
const voiceParameters = {
  dsp: classic, guitar: shared, harpsichord, 'vintage-poly': vintagePoly, 'dub-resonator': dubResonator, nocturne,
};
type Parameter = (typeof voiceParameters)[keyof typeof voiceParameters][number];
export type VoiceParameters = Partial<Record<Parameter, number>>;
type VoiceFactory = (context: AudioContext, outputs: readonly GainNode[]) => Promise<(FaustVoiceControls & { dispose(): void })[]>;
const path = (name: string, parameter: Parameter, voice: number) => '/' + name + '/' + parameter + voice;

export type PerformanceParameter = 'pitch' | 'bend';

export interface FaustVoiceControls {
  readonly blockDuration: number;
  setPerformance(parameter: PerformanceParameter, value: number): void;
  write(voice: number, values: VoiceParameters, at: number): void;
  cancel(voice: number, at: number): void;
}

type Write = { voice: number; values: VoiceParameters; at: number };

export class BlockParameterQueue {
  private queue: Write[] = [];

  add(event: Write): void {
    const index = this.queue.findIndex(entry => entry.at > event.at);
    if (index < 0) this.queue.push(event);
    else this.queue.splice(index, 0, event);
  }

  cancel(voice: number): void {
    this.queue = this.queue.filter(event => event.voice !== voice);
  }

  flush(at: number, apply: (event: Write) => void): void {
    // Use playbackTime, which describes the output block rather than the time of this callback.
    while (this.queue.length && this.queue[0].at <= at + 1e-7) apply(this.queue.shift()!);
  }
}

function scriptControls(
  node: FaustMonoScriptProcessorNode, sampleRate: number, name: string, parameters: readonly Parameter[],
): FaustVoiceControls {
  const events = new BlockParameterQueue();
  const process = node.onaudioprocess!;
  const apply = ({ voice, values }: Write) => {
    for (const parameter of parameters) {
      const value = values[parameter];
      if (value !== undefined) node.setParamValue(path(name, parameter, voice), value);
    }
  };
  node.onaudioprocess = event => {
    events.flush(event.playbackTime, apply);
    process.call(node, event);
  };
  return {
    blockDuration: FAUST_BLOCK_SIZE / sampleRate,
    setPerformance: (parameter, value) => node.setParamValue('/' + name + '/' + parameter, value),
    write: (voice, values, at) => events.add({ voice, values, at }),
    cancel(voice, at) {
      events.cancel(voice);
      events.add({ voice, at, values: { gate: 0, cut: 1 } });
    },
  };
}

function workletControls(
  node: FaustMonoAudioWorkletNode, sampleRate: number, name: string, parameters: readonly Parameter[],
): FaustVoiceControls {
  const voices = Array.from({ length: FAUST_VOICES }, (_, voice) =>
    Object.fromEntries(parameters.map(parameter => {
      const control = node.parameters.get(path(name, parameter, voice));
      if (!control) throw new Error('Missing Faust parameter ' + path(name, parameter, voice));
      return [parameter, control];
    })) as Record<Parameter, AudioParam>);
  return {
    blockDuration: 128 / sampleRate,
    setPerformance: (parameter, value) => node.setParamValue('/' + name + '/' + parameter, value),
    write(voice, values, at) {
      for (const parameter of parameters) {
        const value = values[parameter];
        if (value !== undefined) voices[voice][parameter].setValueAtTime(value, at);
      }
    },
    cancel(voice, at) {
      const controls = voices[voice];
      for (const parameter of parameters) controls[parameter].cancelScheduledValues(at);
      controls.gate.setValueAtTime(0, at);
      controls.cut.setValueAtTime(1, at);
    },
  };
}

type VoiceModel = 'dsp' | AdditionalModel;
export type EffectName = 'delay' | 'reverb' | 'shimmer' | 'auto-wah' | 'tape-stop' | 'granular-freeze' | 'spring-reverb';

async function loadFaust(prefix: VoiceModel | EffectName) {
  const base = new URL('faust/', document.baseURI);
  const abort = new AbortController();
  async function load(name: string): Promise<Response> {
    const response = await fetch(new URL(name, base), { signal: abort.signal });
    if (!response.ok) throw new Error('Faust resource unavailable: ' + name);
    return response;
  }
  const runtime = new URL('faustwasm.js', base).href;
  const timeout = window.setTimeout(() => abort.abort(), 8000);
  const [{ FaustMonoDspGenerator }, json, module] = await Promise.all([
    import(/* @vite-ignore */ runtime) as Promise<typeof import('@grame/faustwasm')>,
    load(prefix + '-meta.json').then(response => response.text()),
    load(prefix + '-module.wasm').then(async response => WebAssembly.compile(await response.arrayBuffer())),
  ]).finally(() => window.clearTimeout(timeout));
  const generator = new FaustMonoDspGenerator();
  const factory = { module, json, soundfiles: {} };
  return { generator, factory };
}

export async function connectFaust(
  context: AudioContext, outputs: readonly GainNode[],
): Promise<FaustVoiceControls[]> {
  return (await loadVoiceFactory('dsp'))(context, outputs);
}

export async function loadVoiceFactory(model: VoiceModel): Promise<VoiceFactory> {
  const { generator, factory } = await loadFaust(model);
  const name = model === 'dsp' ? 'minichord' : 'webchordus-' + model;
  const parameters = voiceParameters[model];
  return async (context, outputs) => {
    const nodes: (FaustMonoAudioWorkletNode | FaustMonoScriptProcessorNode)[] = [];
    try {
      const controls: FaustVoiceControls[] = [];
      // The first Worklet node registers the processor for this context.
      for (const output of outputs) {
        if (context.audioWorklet) {
          const node = await generator.createNode(context, name, factory);
          if (!node) throw new Error('Faust AudioWorklet initialization failed');
          nodes.push(node);
          controls.push(workletControls(node, context.sampleRate, name, parameters));
        } else {
          const node = await generator.createNode(context, name, factory, true, FAUST_BLOCK_SIZE);
          if (!node) throw new Error('Faust ScriptProcessor initialization failed');
          nodes.push(node);
          controls.push(scriptControls(node, context.sampleRate, name, parameters));
        }
        nodes.at(-1)!.connect(output);
      }
      return controls.map((control, index) => ({
        ...control,
        dispose() {
          nodes[index].disconnect();
          nodes[index].destroy();
        },
      }));
    } catch (error) {
      for (const node of nodes) {
        node.disconnect();
        node.destroy();
      }
      throw error;
    }
  };
}

export async function loadFaustEffect(effect: EffectName) {
  const { generator, factory } = await loadFaust(effect);
  const name = 'webchordus-' + effect;
  return async (context: AudioContext) => {
    const node = await generator.createNode(context, name, factory, !context.audioWorklet, FAUST_BLOCK_SIZE);
    if (!node) throw new Error('Faust ' + effect + ' initialization failed');
    node.stop();
    return node;
  };
}
