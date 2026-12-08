export type MixMode = 'crossfade' | 'additive';

export function effectGains(mode: MixMode, percent: number) {
  const amount = Math.max(0, Math.min(1, percent / 100));
  return mode === 'additive' ? { dry: 1, wet: amount * 0.6 } : { dry: 1 - amount, wet: amount };
}

export function createTailLimiter(context: AudioContext): DynamicsCompressorNode {
  // Contain the wet return before it reaches the instrument's master limiter.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.knee.value = 3;
  limiter.ratio.value = 15;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.18;
  return limiter;
}

export function createMasterLimiter(context: BaseAudioContext, destination: AudioNode): DynamicsCompressorNode {
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.12;

  const ceiling = context.createWaveShaper();
  const knee = 0.72;
  const headroom = 0.17;
  ceiling.curve = Float32Array.from({ length: 2049 }, (_, index) => {
    const sample = index / 1024 - 1;
    const amplitude = Math.abs(sample);
    return amplitude <= knee ? sample
      : Math.sign(sample) * (knee + headroom * Math.tanh((amplitude - knee) / headroom));
  });
  limiter.connect(ceiling).connect(destination);
  return limiter;
}
