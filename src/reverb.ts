import { createTailLimiter, effectGains } from './effect-mix.ts';
import type { loadFaustEffect } from './faust-audio.ts';
import { RECLOCK_DEFAULTS } from './reclock.ts';
import type { createReclockNode } from './reclock-node.ts';

export const REVERB_NAMES = { room: 'Room', reclock: 'Reclock', spring: 'Spring' };
export type ReverbMode = keyof typeof REVERB_NAMES;
export const ROOM_DEFAULTS = { level: 0, tail: 1.8 };
export const SPRING_DEFAULTS = { dwell: 48, tone: 50, level: 24 };
export const createReverbSettings = () => ({
  mode: 'room' as ReverbMode,
  room: { ...ROOM_DEFAULTS },
  reclock: { ...RECLOCK_DEFAULTS },
  spring: { ...SPRING_DEFAULTS },
});
type ReverbSettings = ReturnType<typeof createReverbSettings>;
type ReverbStatus = 'ready' | 'loading' | 'error';
type EffectNode = Awaited<ReturnType<Awaited<ReturnType<typeof loadFaustEffect>>>>;

export async function createReverb(context: AudioContext, input: AudioNode,
  createRoom: Awaited<ReturnType<typeof loadFaustEffect>>, statusChanged: () => void,
  createSpring?: () => Promise<EffectNode>) {
  const output = context.createGain();
  const stereo = context.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  input.connect(output);
  input.connect(stereo);

  function wetReturn(node: AudioNode) {
    const wet = context.createGain();
    wet.gain.value = 0;
    node.connect(createTailLimiter(context)).connect(wet).connect(output);
    return wet.gain;
  }

  const room = await createRoom(context);
  const roomSend = context.createGain();
  roomSend.gain.value = 0;
  stereo.connect(roomSend).connect(room);
  const roomGain = wetReturn(room);
  let roomStarted = false;
  let reclock: { processor: Awaited<ReturnType<typeof createReclockNode>>; send: AudioParam; wet: AudioParam } | undefined;
  let spring: { node: EffectNode; send: AudioParam; wet: AudioParam } | undefined;
  const statuses: Record<ReverbMode, ReverbStatus> = { room: 'ready', reclock: 'ready', spring: 'ready' };
  let settings = createReverbSettings();

  function setStatus(mode: ReverbMode, next: ReverbStatus): void {
    statuses[mode] = next;
    if (settings.mode === mode) statusChanged();
  }

  async function loadReclock(): Promise<void> {
    setStatus('reclock', 'loading');
    const closed = () => context.state === 'closed';
    try {
      const { createReclockNode } = await import('./reclock-node.ts');
      if (closed()) return;
      const processor = await createReclockNode(context);
      if (closed()) return;
      const send = context.createGain();
      send.gain.value = 0;
      stereo.connect(send).connect(processor.node);
      const dcBlock = context.createBiquadFilter();
      dcBlock.type = 'highpass';
      dcBlock.frequency.value = 24;
      processor.node.connect(dcBlock);
      reclock = { processor, send: send.gain, wet: wetReturn(dcBlock) };
      apply();
      setStatus('reclock', 'ready');
    } catch {
      if (!closed()) setStatus('reclock', 'error');
    }
  }

  async function loadSpring(): Promise<void> {
    if (!createSpring) return;
    setStatus('spring', 'loading');
    try {
      const node = await createSpring();
      if (context.state === 'closed') {
        node.destroy();
        return;
      }
      const send = context.createGain();
      send.gain.value = 0;
      stereo.connect(send).connect(node);
      spring = { node, send: send.gain, wet: wetReturn(node) };
      node.start();
      apply();
      setStatus('spring', 'ready');
    } catch {
      if (context.state !== 'closed') setStatus('spring', 'error');
    }
  }

  function apply(): void {
    const now = context.currentTime;
    const smooth = (param: AudioParam, value: number) => param.setTargetAtTime(value, now, 0.015);
    const roomLevel = settings.mode === 'room' ? settings.room.level : 0;
    const reclockMix = settings.mode === 'reclock' && reclock ? settings.reclock.mix : 0;
    room.setParamValue('/webchordus-reverb/tail', settings.room.tail);
    if (roomLevel > 0 && !roomStarted) {
      room.start();
      roomStarted = true;
    }
    smooth(roomSend.gain, roomLevel > 0 ? 0.45 : 0);
    smooth(roomGain, effectGains('additive', roomLevel).wet);
    if (reclock) {
      reclock.processor.configure(settings.reclock.clock, settings.reclock.decay);
      smooth(reclock.send, reclockMix > 0 ? 0.55 : 0);
      smooth(reclock.wet, effectGains('additive', reclockMix).wet);
    }
    if (spring) {
      const { dwell, tone, level } = settings.spring;
      const active = settings.mode === 'spring' && level > 0;
      spring.node.setParamValue('/webchordus-spring-reverb/dwell', dwell / 100);
      spring.node.setParamValue('/webchordus-spring-reverb/tone', tone / 100);
      smooth(spring.send, active ? 0.48 : 0);
      smooth(spring.wet, active ? effectGains('additive', level).wet : 0);
    }
  }

  return {
    output,
    get status(): ReverbStatus { return statuses[settings.mode]; },
    update(next: ReverbSettings): void {
      settings = next;
      apply();
      if (next.mode === 'reclock' && next.reclock.mix > 0 && !reclock && statuses.reclock !== 'loading') {
        void loadReclock();
      }
      if (next.mode === 'spring' && next.spring.level > 0 && !spring && statuses.spring !== 'loading') {
        void loadSpring();
      }
    },
  };
}
