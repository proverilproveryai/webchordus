export const RECLOCK_DEFAULTS = { clock: 80, decay: 1.4, mix: 25 };

export function reclockFrequency(clock: number, sampleRate: number): number {
  const fraction = Math.min(100, Math.max(0, clock)) / 100;
  return 500 * (sampleRate / 500) ** fraction;
}

export function createReclock(sampleRate: number) {
  const lines = [0.029, 0.037, 0.043, 0.053].map(seconds => {
    const data = new Float32Array(Math.round(seconds * sampleRate));
    return { data, index: 0, damped: 0, feedback: 0, targetFeedback: 0, tap: data.length };
  });
  let targetStep = reclockFrequency(RECLOCK_DEFAULTS.clock, sampleRate) / sampleRate;
  let step = targetStep;
  let phase = 1;
  let left = 0;
  let right = 0;
  let filteredLeft = 0;
  let filteredRight = 0;
  let decaySeconds = RECLOCK_DEFAULTS.decay;
  const slew = 1 - Math.exp(-1 / (0.02 * sampleRate));

  function configure(clock: number, decay: number): void {
    targetStep = reclockFrequency(clock, sampleRate) / sampleRate;
    decaySeconds = Math.max(0.5, decay);
  }
  configure(RECLOCK_DEFAULTS.clock, RECLOCK_DEFAULTS.decay);

  function tick(inLeft: number, inRight: number): void {
    // Hadamard mixing preserves energy before damping and feedback attenuation.
    for (const line of lines) {
      const read = (line.index + line.data.length - line.tap) % line.data.length;
      line.damped += 0.65 * (line.data[read] - line.damped);
      line.feedback += 0.08 * (line.targetFeedback - line.feedback);
    }
    const [a, b, c, d] = lines;
    const ab = a.damped + b.damped;
    const cd = c.damped + d.damped;
    const x = a.damped - b.damped;
    const y = c.damped - d.damped;
    a.data[a.index] = 0.5 * (inLeft + (ab + cd) * a.feedback);
    b.data[b.index] = 0.5 * (inRight + (x + y) * b.feedback);
    c.data[c.index] = 0.5 * (inLeft + (ab - cd) * c.feedback);
    d.data[d.index] = 0.5 * (-inRight + (x - y) * d.feedback);
    for (const line of lines) {
      line.index++;
      if (line.index === line.data.length) line.index = 0;
    }
    left = (ab - cd) * 0.5;
    right = (x + y) * 0.5;
  }

  return {
    configure,
    process(inputLeft: Float32Array | undefined, inputRight: Float32Array | undefined,
      outputLeft: Float32Array, outputRight: Float32Array) {
      for (const line of lines) {
        // Keep the network compact even at 500 Hz. Feedback uses the actual tap time.
        line.tap = Math.max(2, Math.round(line.data.length * Math.max(step, 0.05)));
        line.targetFeedback = Math.min(0.985, 0.001 ** (line.tap / (sampleRate * step * decaySeconds)));
      }
      for (let frame = 0; frame < outputLeft.length; frame++) {
        const remaining = targetStep - step;
        step = Math.abs(remaining) < 1e-7 ? targetStep : step + remaining * slew;
        const sample = inputLeft?.[frame] ?? 0;
        const stereo = inputRight?.[frame] ?? sample;
        const antialias = Math.min(1, step * 1.45);
        filteredLeft += antialias * (sample - filteredLeft);
        filteredRight += antialias * (stereo - filteredRight);
        if (phase >= 1) {
          phase -= 1;
          tick(filteredLeft, filteredRight);
        }
        phase += step;
        outputLeft[frame] = left;
        outputRight[frame] = right;
      }
    },
  };
}
