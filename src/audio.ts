import { PLAYING_WINDOWS, type NoteEvent, type PlayingWindow } from './instrument.ts';

import { connectFaust, loadVoiceFactory, type FaustVoiceControls, type PerformanceParameter } from './faust-audio.ts';
import { FaustVoiceBank, type VoiceEnvelope } from './faust-voices.ts';
import { EffectsBus } from './effects.ts';
import { createMasterLimiter } from './effect-mix.ts';
import { createGuitarAmp, SynthTone } from './synth-tone.ts';
import {
  ADDITIONAL_MODELS, SYNTH_SLOTS, createPatch, isAdditionalModel, voiceShape,
  type AdditionalModel, type SynthModel, type SynthSlot,
} from './synth-patch.ts';

type Banks = Record<PlayingWindow, FaustVoiceBank>;
type WindowRoutes = Record<PlayingWindow, Record<SynthSlot, GainNode>>;
type VoiceGraph = { context: AudioContext; ready: Promise<Banks>; banks?: Banks };
type EnvelopeTrace = { model: SynthModel; voice: VoiceEnvelope };
const voiceBanks = ([upper, lower]: FaustVoiceControls[]): Banks =>
  ({ upper: new FaustVoiceBank(upper), lower: new FaustVoiceBank(lower) });

export const DEFAULT_WINDOW_VOLUME = { upper: 0.55, lower: 0.8 };
export const DEFAULT_OUTPUT_LEVEL = 1;

export class Synth {
  private context?: AudioContext;
  private mix?: GainNode;
  private muted = false;
  private buses?: Record<PlayingWindow, GainNode>;
  private outputs?: Record<SynthSlot, GainNode>;
  private sends?: WindowRoutes;
  private guitarBuses?: Record<PlayingWindow, GainNode>;
  private guitarSends?: WindowRoutes;
  private guitarAmps?: Record<SynthSlot, ReturnType<typeof createGuitarAmp>>;
  private readonly traces: Record<SynthSlot, EnvelopeTrace[]> = { A: [], B: [] };
  private voices?: Banks;
  private tones?: Record<SynthSlot, SynthTone>;
  private readonly factories: Partial<Record<AdditionalModel, ReturnType<typeof loadVoiceFactory>>> = {};
  private readonly graphs: Partial<Record<AdditionalModel, VoiceGraph>> = {};
  private readonly levels: Record<PlayingWindow, number> = { ...DEFAULT_WINDOW_VOLUME };
  private readonly outputLevels: Record<SynthSlot, number> = { A: DEFAULT_OUTPUT_LEVEL, B: DEFAULT_OUTPUT_LEVEL };
  private readonly bends: Record<PlayingWindow, number> = { upper: 0, lower: 0 };
  private readonly routes: Record<PlayingWindow, SynthSlot> = { upper: 'A', lower: 'B' };
  readonly patches = { A: createPatch('A'), B: createPatch('B') };
  readonly effects = new EffectsBus();

  onStateChange?: (state: AudioContextState) => void;

  private starting?: Promise<void>;
  enable(): Promise<void> {
    return this.starting ??= this.start().finally(() => { this.starting = undefined; });
  }

  private async start(): Promise<void> {
    const context = this.context ?? this.createContext();
    let timeout: number | undefined;
    try {
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(() => reject(new Error('AudioContext timed out')), 1500);
        }),
      ]);
      if (context.state !== 'running') throw new Error('AudioContext did not start');
      window.clearTimeout(timeout);
      if (!this.voices) {
        this.connectMain(context);
        const [banks, effects] = await Promise.allSettled([
          connectFaust(context, [this.buses!.upper, this.buses!.lower]),
          this.effects.connect(context, this.outputs!, this.mix!),
        ]);
        if (banks.status === 'rejected') throw banks.reason;
        if (effects.status === 'rejected') throw effects.reason;
        if (context.state !== 'running') throw new Error('AudioContext interrupted during initialization');
        for (const model of ADDITIONAL_MODELS) {
          if (!SYNTH_SLOTS.some(slot => this.patches[slot].model === model)) continue;
          await this.connectModel(model, context);
          if (context.state !== 'running') throw new Error('AudioContext interrupted during initialization');
        }
        this.voices = voiceBanks(banks.value);
        this.initializePerformance(this.voices);
      }
    } catch (error) {
      this.silence();
      this.context = undefined;
      this.voices = undefined;
      this.tones = undefined;
      for (const model of ADDITIONAL_MODELS) delete this.graphs[model];
      this.guitarBuses = this.guitarSends = this.guitarAmps = undefined;
      this.effects.resetGraph();
      void context.close().catch(() => {});
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  get state(): AudioContextState | undefined {
    return this.context?.state;
  }

  setVolume(window: PlayingWindow, volume: number): void {
    this.levels[window] = volume;
    if (!this.context) return;
    for (const bus of [this.buses?.[window], this.guitarBuses?.[window]]) {
      bus?.gain.setTargetAtTime(volume, this.context.currentTime, 0.015);
    }
  }

  getVolume(window: PlayingWindow): number {
    return this.levels[window];
  }

  setOutputLevel(slot: SynthSlot, level: number): void {
    this.outputLevels[slot] = level;
    const output = this.outputs?.[slot];
    if (output && this.context) output.gain.setTargetAtTime(level, this.context.currentTime, 0.015);
  }

  getOutputLevel(slot: SynthSlot): number {
    return this.outputLevels[slot];
  }

  async selectModel(slot: SynthSlot, model: SynthModel): Promise<void> {
    if (isAdditionalModel(model)) {
      await this.prepareModel(model);
      if (this.voices && this.context) await this.connectModel(model, this.context);
    }
    this.patches[slot].model = model;
    this.updateModulation(slot);
  }

  updateModulation(slot: SynthSlot): void {
    const patch = this.patches[slot];
    const modulation = patch.modulation[patch.model];
    this.tones?.[slot].update('chorus' in modulation ? modulation.chorus : 0);
    this.guitarAmps?.[slot].setDrive(patch.modulation.guitar.drive);
  }

  setPitch(slot: SynthSlot, semitones: number): void {
    this.patches[slot].pitch = semitones;
    for (const window of PLAYING_WINDOWS) {
      if (this.routes[window] === slot) this.setWindowPerformance(window, 'pitch', semitones);
    }
  }

  setBend(window: PlayingWindow, amount: number): void {
    this.bends[window] = amount;
    this.setWindowPerformance(window, 'bend', amount);
  }

  private setWindowPerformance(window: PlayingWindow, parameter: PerformanceParameter, value: number): void {
    for (const bank of this.windowBanks(window)) bank.setPerformance(parameter, value);
  }

  private initializePerformance(banks: Banks): void {
    for (const window of PLAYING_WINDOWS) {
      banks[window].setPerformance('bend', this.bends[window]);
      banks[window].setPerformance('pitch', this.patches[this.routes[window]].pitch);
    }
  }

  envelopeTrace(slot: SynthSlot) {
    const now = this.context?.currentTime ?? 0;
    const model = this.patches[slot].model;
    const voice = this.traces[slot].reduce<VoiceEnvelope | undefined>((latest, trace) => {
      const candidate = trace.voice;
      return trace.model === model
        && !candidate.cancelled && candidate.startedAt <= now && now < candidate.freeAt
        && (!latest || candidate.startedAt >= latest.startedAt) ? candidate : latest;
    }, undefined);
    return voice && { voice, now };
  }

  private trackEnvelope(slot: SynthSlot, voice: VoiceEnvelope, now: number): void {
    const active = this.traces[slot].filter(trace => !trace.voice.cancelled && trace.voice.freeAt > now);
    active.push({ model: this.patches[slot].model, voice });
    this.traces[slot] = active;
  }

  getRoute(window: PlayingWindow): SynthSlot {
    return this.routes[window];
  }

  setRoute(window: PlayingWindow, target: SynthSlot): boolean {
    if (this.routes[window] === target) return false;
    this.routes[window] = target;
    this.setWindowPerformance(window, 'pitch', this.patches[target].pitch);
    if (this.context) {
      const now = this.context.currentTime;
      for (const sends of [this.sends?.[window], this.guitarSends?.[window]]) {
        sends?.A.gain.setTargetAtTime(Number(target === 'A'), now, 0.015);
        sends?.B.gain.setTargetAtTime(Number(target === 'B'), now, 0.015);
      }
    }
    return true;
  }

  play(events: readonly NoteEvent[], delay = 0): void {
    const context = this.context;
    if (!this.voices || !context || !events.length) return;
    const now = context.currentTime;
    for (const event of events) {
      const banks = this.windowBanks(event.window);
      if (event.type === 'noteOff') {
        for (const bank of banks) bank.releaseHeld(event.voice, now);
      } else if (context.state === 'running') {
        const slot = this.routes[event.window];
        const patch = this.patches[slot];
        const bank = this.bankFor(event.window, patch.model);
        if (!bank) continue;
        for (const previous of banks) {
          if (previous !== bank) previous.releaseHeld(event.voice, now);
        }
        const voice = bank.attack(event, now, delay, voiceShape(patch));
        this.trackEnvelope(slot, voice, now);
      }
    }
  }

  scheduleNote(event: Extract<NoteEvent, { type: 'noteOn' }>, at: number, until: number): () => void {
    const context = this.context;
    if (!this.voices || !context || context.state !== 'running') return () => {};
    const now = context.currentTime;
    const onset = now + Math.max(0, at - performance.now()) / 1000;
    const slot = this.routes[event.window];
    const patch = this.patches[slot];
    const bank = this.bankFor(event.window, patch.model);
    if (!bank) return () => {};
    const shape = voiceShape(patch);
    const { voice, cancel } = bank.schedule(event, now, onset, onset + (until - at) / 1000, shape);
    this.trackEnvelope(slot, voice, now);
    return () => cancel(context.currentTime);
  }

  silenceWindow(window: PlayingWindow): void {
    if (!this.context) return;
    const now = this.context.currentTime;
    for (const bank of this.windowBanks(window)) bank.silence(now);
  }

  silence(): void {
    for (const window of PLAYING_WINDOWS) this.silenceWindow(window);
  }

  private bankFor(window: PlayingWindow, model: SynthModel): FaustVoiceBank | undefined {
    return isAdditionalModel(model) ? this.graphs[model]?.banks?.[window] : this.voices?.[window];
  }

  private windowBanks(window: PlayingWindow): FaustVoiceBank[] {
    return [this.voices?.[window], ...ADDITIONAL_MODELS.map(model => this.graphs[model]?.banks?.[window])]
      .filter(bank => bank !== undefined);
  }

  private prepareModel(model: AdditionalModel): ReturnType<typeof loadVoiceFactory> {
    return this.factories[model] ??= loadVoiceFactory(model).catch(error => {
      delete this.factories[model];
      throw error;
    });
  }

  private connectModel(model: AdditionalModel, context: AudioContext): Promise<Banks> {
    const existing = this.graphs[model];
    if (existing?.context === context) return existing.ready;
    const ready = this.prepareModel(model).then(async connect => {
      const buses = model === 'guitar'
        ? { upper: context.createGain(), lower: context.createGain() } : this.buses!;
      const banks = voiceBanks(await connect(context, [buses.upper, buses.lower]));
      if (model === 'guitar') {
        const amps = {
          A: createGuitarAmp(context, this.outputs!.A, this.patches.A.modulation.guitar.drive),
          B: createGuitarAmp(context, this.outputs!.B, this.patches.B.modulation.guitar.drive),
        };
        this.guitarAmps = amps;
        this.guitarBuses = buses;
        this.guitarSends = this.connectWindows(context, buses, { A: amps.A.input, B: amps.B.input });
      }
      this.initializePerformance(banks);
      return banks;
    });
    const graph: VoiceGraph = { context, ready };
    this.graphs[model] = graph;
    void ready.then(banks => { graph.banks = banks; }, () => {
      if (this.graphs[model] === graph) delete this.graphs[model];
    });
    return ready;
  }

  get mainReady() { return !!this.voices; }
  get isMuted() { return this.muted; }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (!this.mix) return;
    const at = this.mix.context.currentTime;
    const gain = this.mix.gain;
    gain.cancelScheduledValues(at);
    gain.setTargetAtTime(muted ? 0 : 1, at, .005);
    gain.setValueAtTime(muted ? 0 : 1, at + .04);
  }

  async resumeMaster() {
    const context = this.context ?? this.createContext();
    await context.resume();
    if (context.state !== 'running') throw new Error('Audio unavailable');
  }

  // Local and A/B share the master, never the sends or the voice allocator.
  async prepareChord(model: 'classic' | 'vintage-poly') {
    const context = this.context ?? this.createContext();
    await context.resume();
    const factory = model === 'classic' ? await loadVoiceFactory('dsp') : await this.prepareModel(model);
    const dry = context.createGain();
    dry.gain.value = 0;
    const [controls] = await factory(context, [dry]);
    if (this.context !== context || context.state !== 'running') {
      controls.dispose();
      throw new Error('Audio interrupted');
    }
    const bank = new FaustVoiceBank(controls);
    dry.connect(this.mix!);
    return {
      context, bank,
      volume(value: number) { dry.gain.setTargetAtTime(value, context.currentTime, .015); },
      close() {
        bank.silence(context.currentTime);
        const dispose = () => {
          dry.disconnect();
          controls.dispose();
        };
        if (context.state !== 'running') return dispose();
        // Fade in audio time. Only resource disposal waits on the main thread.
        dry.gain.setTargetAtTime(0, context.currentTime, .001);
        window.setTimeout(dispose, 20);
      },
    };
  }

  private createContext(): AudioContext {
    const context = new AudioContext({ latencyHint: 'interactive' });
    this.mix = context.createGain();
    this.mix.gain.value = this.muted ? 0 : 1;
    this.mix.connect(createMasterLimiter(context, context.destination));
    this.context = context;
    context.addEventListener('statechange', () => {
      if (this.context === context) this.onStateChange?.(context.state);
    });
    return context;
  }

  private connectMain(context: AudioContext) {
    const outputs = { A: context.createGain(), B: context.createGain() };
    for (const slot of SYNTH_SLOTS) {
      outputs[slot].gain.value = this.outputLevels[slot];
    }
    const tones = {
      A: new SynthTone(context, outputs.A),
      B: new SynthTone(context, outputs.B),
    };
    const buses = { upper: context.createGain(), lower: context.createGain() };
    this.outputs = outputs;
    this.tones = tones;
    this.buses = buses;
    this.sends = this.connectWindows(context, buses, { A: tones.A.input, B: tones.B.input });
    for (const slot of SYNTH_SLOTS) this.updateModulation(slot);
  }

  private connectWindows(
    context: AudioContext, buses: Record<PlayingWindow, GainNode>, targets: Record<SynthSlot, AudioNode>,
  ): WindowRoutes {
    const sends = {
      upper: { A: context.createGain(), B: context.createGain() },
      lower: { A: context.createGain(), B: context.createGain() },
    };
    for (const window of PLAYING_WINDOWS) {
      buses[window].gain.value = this.levels[window];
      for (const slot of SYNTH_SLOTS) {
        const send = sends[window][slot];
        send.gain.value = Number(this.routes[window] === slot);
        buses[window].connect(send).connect(targets[slot]);
      }
    }
    return sends;
  }
}
