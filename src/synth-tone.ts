import { createStereoChorus } from './chorus.ts';

// The chorus belongs to the oscillator models. The guitar bypasses it and
// enters the channel through its own shared preamp and cabinet.
export class SynthTone {
  readonly input: GainNode;
  private readonly dry: GainNode;
  private chorus?: { wet: GainNode; effect: ReturnType<typeof createStereoChorus> };

  constructor(private readonly context: AudioContext, private readonly output: GainNode) {
    this.input = context.createGain();
    this.dry = context.createGain();
    this.input.connect(this.dry).connect(output);
  }

  update(chorus: number): void {
    const amount = chorus / 100;
    const now = this.context.currentTime;
    if (amount > 0) this.chorus ??= this.startChorus();
    if (this.chorus) {
      this.chorus.wet.gain.setTargetAtTime(amount * 0.5, now, 0.02);
      this.chorus.effect.update(0.7, amount);
    }
    this.dry.gain.setTargetAtTime(1 - amount * 0.25, now, 0.02);
  }

  private startChorus() {
    const effect = createStereoChorus(this.context);
    const wet = this.context.createGain();
    wet.gain.value = 0;
    this.input.connect(effect.input);
    effect.output.connect(wet).connect(this.output);
    return { wet, effect };
  }
}

export function createGuitarAmp(context: AudioContext, output: AudioNode, drive: number) {
  function filter(type: BiquadFilterType, frequency: number, q: number, gain = 0) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.gain.value = gain;
    return node;
  }
  const input = filter('highpass', 90, 0);
  const preamp = context.createGain();
  const overdrive = context.createWaveShaper();
  overdrive.oversample = '2x';
  // The drive knob moves the input level against a fixed asymmetric curve.
  overdrive.curve = Float32Array.from({ length: 2049 }, (_, index) => {
    const sample = (index / 1024 - 1) * 2;
    return Math.tanh(1.45 * sample + 0.12 * sample * sample);
  });
  const cabinetLevel = context.createGain();
  cabinetLevel.gain.value = 0.20;
  input.connect(preamp).connect(overdrive)
    .connect(filter('lowpass', 4200, -2.32)).connect(filter('lowpass', 4200, 2.32))
    .connect(filter('peaking', 300, 0.9, -3)).connect(filter('peaking', 1850, 1.1, 4))
    .connect(filter('highpass', 100, -3))
    .connect(cabinetLevel).connect(output);

  const gain = (amount: number) => 1.2 * 10 ** (amount * 0.012);
  preamp.gain.value = gain(drive);
  return {
    input,
    setDrive(amount: number) { preamp.gain.setTargetAtTime(gain(amount), context.currentTime, 0.02); },
  };
}
