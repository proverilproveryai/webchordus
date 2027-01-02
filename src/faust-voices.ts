import { DEFAULT_VELOCITY, type NoteEvent } from './instrument.ts';
import { FAUST_VOICES, type FaustVoiceControls, type PerformanceParameter } from './faust-audio.ts';
import type { Envelope, VoiceShape } from './synth-patch.ts';

type NoteOn = Extract<NoteEvent, { type: 'noteOn' }>;
const FADE_SECONDS = 0.005;
export type VoiceEnvelope = {
  envelope: Envelope;
  cancelled: boolean;
  startedAt: number;
  releaseAt: number;
  freeAt: number;
};

type Voice = VoiceEnvelope & { index: number; id: string; minDuration: number; tail: number };

export class FaustVoiceBank {
  private readonly controls: FaustVoiceControls;
  private readonly slots = new Array<Voice | undefined>(FAUST_VOICES).fill(undefined);
  private readonly reusableAt = new Array<number>(FAUST_VOICES).fill(0);
  private readonly held = new Map<string, Voice>();
  private stamp = 0;

  constructor(controls: FaustVoiceControls) {
    this.controls = controls;
  }

  setPerformance(parameter: PerformanceParameter, value: number): void {
    this.controls.setPerformance(parameter, value);
  }

  attack(event: NoteOn, now: number, delay: number, shape: VoiceShape): VoiceEnvelope {
    this.releaseHeld(event.voice, now);
    const voice = this.start(event, now, now + delay, shape);
    this.held.set(event.voice, voice);
    return voice;
  }

  // Retrigger is a finite articulation. Queue both edges on the audio clock
  // so a delayed JS note-off never extends the gate into the next stroke.
  repeat(event: NoteOn, now: number, period: number, shape: VoiceShape): VoiceEnvelope {
    this.releaseHeld(event.voice, now);
    const block = this.controls.blockDuration;
    const gate = Math.max(block, Math.min(period * .55, period - block - .006));
    const rise = Math.min(shape.envelope.attack / 1000, gate * .7);
    const tail = Math.min(shape.tail, Math.max(.005, period * .30 - block));
    const voice = this.start(event, now, now, {
      ...shape, minimum: 0, tail,
      parameters: { ...shape.parameters, attack: rise, release: tail },
    }, true);
    this.held.set(event.voice, voice);
    voice.releaseAt = voice.startedAt + gate;
    // The existing Faust release reaches zero linearly. Reserve a block for
    // rounding; unlike a stolen voice this needs no additional cut/reset.
    voice.freeAt = voice.releaseAt + tail + block;
    this.controls.write(voice.index, { gate: 0 }, voice.releaseAt);
    return voice;
  }

  releaseHeld(id: string, now: number): void {
    const voice = this.held.get(id);
    if (!voice) return;
    this.held.delete(id);
    if (Number.isFinite(voice.releaseAt)) {
      if (now < voice.releaseAt) this.controls.write(voice.index, { gate: 0 }, Math.max(now, voice.startedAt));
      return;
    }
    this.release(voice, now);
  }

  schedule(event: NoteOn, now: number, at: number, until: number, shape: VoiceShape) {
    const voice = this.start(event, now, at, shape);
    this.release(voice, voice.startedAt + Math.max(0, until - at));
    return { voice, cancel: (cancelledAt: number) => this.cancel(voice, cancelledAt) };
  }

  silence(now: number): void {
    for (const voice of this.slots) {
      if (voice) this.cancel(voice, now);
    }
  }

  private start(event: NoteOn, now: number, at: number, shape: VoiceShape, repeat = false): Voice {
    const index = this.chooseSlot(now, at);
    const previous = this.slots[index];
    if (previous) {
      // Finishing a near-silent tail is quicker than restarting the 5 ms
      // stealing fade. Never queue beyond that existing reuse budget.
      if (repeat && previous.releaseAt <= now && previous.freeAt <= now + FADE_SECONDS + this.controls.blockDuration) {
        at = Math.max(at, previous.freeAt);
      } else if (previous.freeAt > now) this.cancel(previous, now);
      if (this.held.get(previous.id) === previous) this.held.delete(previous.id);
    }
    const startedAt = Math.max(at, this.reusableAt[index]);
    const harp = event.timbre === 'harp';
    this.stamp = (this.stamp % 1048575) + 1;
    const voice = {
      index, id: event.voice, startedAt, releaseAt: Infinity, freeAt: Infinity,
      minDuration: shape.minimum, tail: shape.tail, envelope: shape.envelope, cancelled: false,
    };
    this.slots[index] = voice;
    this.controls.write(index, {
      frequency: 440 * 2 ** ((event.note - 69) / 12),
      level: event.velocity / DEFAULT_VELOCITY,
      harp: Number(harp), stamp: this.stamp, gate: 1, cut: 0,
      ...shape.parameters,
    }, startedAt);
    return voice;
  }

  private release(voice: Voice, requested: number): void {
    const block = this.controls.blockDuration;
    // ScriptProcessor applies both edges on block boundaries. Round the
    // minimum up so the actual gate never skips the end of Decay.
    const minDuration = block > 0 ? Math.max(1, Math.ceil(voice.minDuration / block)) * block : voice.minDuration;
    voice.releaseAt = Math.max(requested, voice.startedAt + minDuration);
    const tailEnd = voice.releaseAt + voice.tail + block;
    voice.freeAt = tailEnd + FADE_SECONDS + block;
    this.controls.write(voice.index, { gate: 0 }, voice.releaseAt);
    this.controls.write(voice.index, { cut: 1 }, tailEnd);
  }

  private chooseSlot(now: number, at: number): number {
    const free = this.slots.findIndex((voice, index) => this.reusableAt[index] <= at && (!voice || voice.freeAt <= now));
    if (free >= 0) return free;
    let cooling = -1;
    let oldest: Voice | undefined;
    let releasing: Voice | undefined;
    for (const [index, voice] of this.slots.entries()) {
      if (!voice) {
        if (cooling < 0 || this.reusableAt[index] < this.reusableAt[cooling]) cooling = index;
        continue;
      }
      if (!oldest || voice.startedAt < oldest.startedAt) oldest = voice;
      if (voice.releaseAt <= now && (!releasing || voice.releaseAt < releasing.releaseAt)) releasing = voice;
    }
    return cooling >= 0 ? cooling : (releasing ?? oldest)!.index;
  }

  private cancel(voice: Voice, at: number): void {
    if (this.slots[voice.index] !== voice) return;
    voice.cancelled = true;
    this.slots[voice.index] = undefined;
    const block = this.controls.blockDuration;
    if (voice.startedAt <= at + block && voice.freeAt > at) {
      this.reusableAt[voice.index] = at + FADE_SECONDS + block;
    }
    if (this.held.get(voice.id) === voice) this.held.delete(voice.id);
    this.controls.cancel(voice.index, at);
  }
}
