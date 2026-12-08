import { createFilter, FILTER_DEFAULTS } from './filter.ts';
import { loadFaustEffect, type EffectName } from './faust-audio.ts';
import { createInsertSettings, createInsertStage, isFaustInsert } from './insert-effects.ts';
import { SYNTH_SLOTS, type SynthSlot } from './synth-patch.ts';
import { createReverb, createReverbSettings } from './reverb.ts';

export const INSERT_SLOTS = ['FX1', 'FX2', 'FX3'] as const;
export type InsertSlot = (typeof INSERT_SLOTS)[number];
export const FX_DEFAULTS = {
  filter: FILTER_DEFAULTS,
  delay: { mix: 0, division: 0.75, feedback: 35 },
};
const createSettings = () => ({
  filter: { ...FX_DEFAULTS.filter },
  inserts: { FX1: createInsertSettings(), FX2: createInsertSettings(), FX3: createInsertSettings() },
  delay: { ...FX_DEFAULTS.delay },
  reverb: createReverbSettings(),
});
type Settings = ReturnType<typeof createSettings>;
type EffectFactory = Awaited<ReturnType<typeof loadFaustEffect>>;
type CreateEffectNode = (effect: EffectName) => ReturnType<EffectFactory>;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const delaySeconds = (division: number, bpm: number) => clamp(60 * division / bpm, 0.005, 3);

export async function createDelay(context: AudioContext, input: AudioNode, factory: EffectFactory) {
  const output = context.createGain();
  const send = context.createGain();
  send.gain.value = 0;
  const wet = context.createGain();
  wet.gain.value = 0.65;
  const node = await factory(context);
  const stereo = context.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  stereo.connect(node);
  input.connect(output);
  input.connect(send).connect(stereo);
  wet.connect(output);
  node.connect(wet);
  let started = false;
  return {
    output,
    setLevel(value: number) {
      if (value > 0 && !started) {
        node.start();
        started = true;
      }
      const now = context.currentTime;
      send.gain.setTargetAtTime(Math.max(0, Math.min(100, value)) / 100, now, 0.008);
    },
    setParam: (name: string, value: number) => node.setParamValue(name, value),
  };
}

async function createChain(
  context: AudioContext, input: AudioNode, output: AudioNode, delayFactory: EffectFactory, reverbFactory: EffectFactory,
  createNode: CreateEffectNode, onInsertStatus: (insert: InsertSlot) => void, onReverbStatus: () => void,
) {
  const filter = createFilter(context, input);
  const FX1 = createInsertStage(context, filter.output, createNode, () => onInsertStatus('FX1'));
  const FX2 = createInsertStage(context, FX1.output, createNode, () => onInsertStatus('FX2'));
  const FX3 = createInsertStage(context, FX2.output, createNode, () => onInsertStatus('FX3'));
  const delay = await createDelay(context, FX3.output, delayFactory);
  const reverb = await createReverb(context, delay.output, reverbFactory, onReverbStatus, () => createNode('spring-reverb'));
  reverb.output.connect(output);
  return { filter, inserts: { FX1, FX2, FX3 }, delay, reverb };
}

export class EffectsBus {
  readonly settings = { A: createSettings(), B: createSettings() };
  onInsertStatus?: (slot: SynthSlot, insert: InsertSlot) => void;
  onReverbStatus?: (slot: SynthSlot) => void;
  private tempo = 120;
  private readonly throws = new Set<SynthSlot>();
  sampleRate = 48_000;
  private readonly factories: Partial<Record<EffectName, ReturnType<typeof loadFaustEffect>>> = {};
  private readonly holds = { A: new Set<InsertSlot>(), B: new Set<InsertSlot>() };
  private chains: Partial<Record<SynthSlot, Awaited<ReturnType<typeof createChain>>>> = {};

  async connect(context: AudioContext, slots: Record<SynthSlot, GainNode>, mix: AudioNode): Promise<void> {
    this.sampleRate = context.sampleRate;
    const [delay, reverb] = await Promise.all([loadFaustEffect('delay'), loadFaustEffect('reverb')]);
    // The generator registers its AudioWorklet processor on first use.
    // Serialize creation so simultaneous selections share registration.
    let pending = Promise.resolve();
    const createNode: CreateEffectNode = effect => {
      const node = pending.then(async () => (await this.prepareEffect(effect))(context));
      pending = node.then(() => {}, () => {});
      return node;
    };
    for (const slot of SYNTH_SLOTS) {
      this.chains[slot] = await createChain(context, slots[slot], mix, delay, reverb, createNode, insert => {
        this.onInsertStatus?.(slot, insert);
      }, () => this.onReverbStatus?.(slot));
      for (const section of ['filter', ...INSERT_SLOTS, 'delay', 'reverb'] as const) this.update(slot, section);
      for (const insert of this.holds[slot]) this.chains[slot]?.inserts[insert].setHeld(true);
      this.onReverbStatus?.(slot);
    }
  }

  resetGraph(): void {
    this.chains = {};
    this.throws.clear();
    for (const slot of SYNTH_SLOTS) this.holds[slot].clear();
  }

  setDelayThrow(slot: SynthSlot, active: boolean): void {
    if (active) this.throws.add(slot);
    else this.throws.delete(slot);
    this.update(slot, 'delay');
  }

  setInsertHold(slot: SynthSlot, insert: InsertSlot, active: boolean): void {
    if (active) this.holds[slot].add(insert);
    else this.holds[slot].delete(insert);
    this.chains[slot]?.inserts[insert].setHeld(active);
  }

  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm) || bpm <= 0 || this.tempo === bpm) return;
    this.tempo = bpm;
    for (const slot of SYNTH_SLOTS) {
      this.updateDelayTime(slot);
      this.chains[slot]?.filter.setRate(this.settings[slot].filter, bpm);
    }
  }

  insertStatus(slot: SynthSlot, insert: InsertSlot) {
    return this.chains[slot]?.inserts[insert].status ?? 'ready';
  }

  reverbStatus(slot: SynthSlot) {
    return this.chains[slot]?.reverb.status ?? 'ready';
  }

  update(slot: SynthSlot, section: Exclude<keyof Settings, 'inserts'> | InsertSlot): void {
    const chain = this.chains[slot];
    const settings = this.settings[slot];
    if (!chain) {
      if (section in settings.inserts) {
        const kind = settings.inserts[section as InsertSlot].type;
        if (isFaustInsert(kind)) void this.prepareEffect(kind).catch(() => {});
      }
      if (section === 'reverb' && settings.reverb.mode === 'spring') {
        void this.prepareEffect('spring-reverb').catch(() => {});
      }
      return;
    }
    switch (section) {
      case 'filter':
        chain.filter.update(settings.filter, this.tempo);
        break;
      case 'delay':
        this.updateDelayTime(slot);
        chain.delay.setParam('/webchordus-delay/feedback', settings.delay.feedback / 100);
        chain.delay.setLevel(this.throws.has(slot) ? 100 : settings.delay.mix);
        break;
      case 'reverb':
        chain.reverb.update(settings.reverb);
        break;
      default:
        chain.inserts[section].update(settings.inserts[section]);
    }
  }

  private prepareEffect(effect: EffectName): ReturnType<typeof loadFaustEffect> {
    return this.factories[effect] ??= loadFaustEffect(effect).catch(error => {
      delete this.factories[effect];
      throw error;
    });
  }

  private updateDelayTime(slot: SynthSlot): void {
    const seconds = delaySeconds(this.settings[slot].delay.division, this.tempo);
    this.chains[slot]?.delay.setParam('/webchordus-delay/delayTime', seconds);
  }
}
