import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FaustMonoWebAudioDsp, FaustWasmInstantiator } from '@grame/faustwasm/dist/esm/index.js';

const sampleRate = 48000;
const blockSize = 512;

async function compile(source: string) {
  const directory = await mkdtemp(join(tmpdir(), 'webchordus-dsp-test-'));
  try {
    const compiler = fileURLToPath(new URL('../node_modules/@grame/faustwasm/scripts/faust2wasm.js', import.meta.url));
    const input = fileURLToPath(new URL('../audio/' + source + '.dsp', import.meta.url));
    const sources = fileURLToPath(new URL('../audio/', import.meta.url));
    execFileSync(process.execPath, [compiler, input, directory, '-no-template', '-I', sources]);
    const json = await readFile(join(directory, 'dsp-meta.json'), 'utf8');
    const module = await WebAssembly.compile(await readFile(join(directory, 'dsp-module.wasm')));
    const instance = await FaustWasmInstantiator.createAsyncMonoDSPInstance({ module, json, soundfiles: {} });
    const dsp = new FaustMonoWebAudioDsp(instance, sampleRate, 4, blockSize, {});
    dsp.start();
    return dsp;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('the compiled stereo delay produces crossed repeats and feeds a separate stereo reverb', async () => {
  const [dsp, reverb] = await Promise.all([compile('delay'), compile('reverb')]);
  const input = Array.from({ length: 2 }, () => new Float32Array(blockSize));
  const output = Array.from({ length: 2 }, () => new Float32Array(blockSize));
  const room = output.map(() => new Float32Array(blockSize));
  let firstWet = Infinity;
  let wetEnergy = 0;
  const peaks = output.map(() => ({ frame: 0, magnitude: 0 }));
  input[0][0] = 1;
  for (let frame = 0; frame < sampleRate; frame += blockSize) {
    dsp.compute(input, output);
    input[0][0] = 0;
    reverb.compute(output, room);
    assert.ok(room.every(channel => channel.every(Number.isFinite)));
    for (const channel of room) {
      channel.forEach((value, index) => {
        if (Math.abs(value) > 1e-7) firstWet = Math.min(firstWet, frame + index);
        wetEnergy += value * value;
      });
    }
    output.forEach((samples, channel) => {
      assert.ok(samples.every(Number.isFinite), 'Non-finite return in block starting at frame ' + frame);
      const peak = peaks[channel];
      samples.forEach((sample, index) => {
        if (Math.abs(sample) > peak.magnitude) {
          peak.magnitude = Math.abs(sample);
          peak.frame = frame + index;
        }
      });
    });
  }
  assert.ok(firstWet >= 0.375 * sampleRate && firstWet < 0.6 * sampleRate);
  assert.ok(wetEnergy > 0.001);
  assert.ok(peaks[0].magnitude > 0.1);
  assert.ok(peaks[1].magnitude > 0.01);
  assert.ok(Math.abs(peaks[0].frame / sampleRate - 0.375) < 0.001);
  assert.ok(Math.abs(peaks[1].frame / sampleRate - 0.750) < 0.001);
});

const rms = (values: Float32Array) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);

async function stereoEffect(name: string) {
  const dsp = await compile(name);
  const input = [new Float32Array(blockSize), new Float32Array(blockSize)];
  const output = [new Float32Array(blockSize), new Float32Array(blockSize)];
  let frame = 0;
  return {
    set(key: string, value: number) { dsp.setParamValue('/webchordus-' + name + '/' + key, value); },
    render(blocks: number, source = (_time: number) => 0, right = 0.5) {
      const stereo = output.map(() => new Float32Array(blockSize * blocks));
      for (let block = 0; block < blocks; block++) {
        for (let i = 0; i < blockSize; i++, frame++) {
          input[0][i] = source(frame / sampleRate);
          input[1][i] = input[0][i] * right;
        }
        dsp.compute(input, output);
        for (const [channel, samples] of output.entries()) {
          assert.ok(samples.every(sample => Number.isFinite(sample) && Math.abs(sample) < 8));
          stereo[channel].set(samples, block * blockSize);
        }
      }
      return stereo;
    },
  };
}

test('stereo Auto-Wah follows attacks on both channels', async () => {
  const effect = await stereoEffect('auto-wah');
  const chord = (time: number) => Math.sin(2 * Math.PI * 440 * time) + 0.5 * Math.sin(2 * Math.PI * 880 * time);
  const processed = effect.render(24, time => 0.28 * chord(time));
  const left = processed[0].slice(-8192);
  const right = processed[1].slice(-8192);
  assert.ok(rms(left) > .025);
  assert.ok(Math.abs(rms(left) / rms(right) - 2) < .01);
  effect.set('depth', 0);
  const neutral = effect.render(24, time => 0.28 * chord(time))[0].slice(-8192);
  const color = (audio: Float32Array) => spectralPower(audio, 880) / spectralPower(audio, 440);
  assert.ok(Math.abs(color(left) - color(neutral)) > .07);
});

test('Tape Stop slows audio, stops and resumes on release', async () => {
  const effect = await stereoEffect('tape-stop');
  const tone = (time: number) => 0.4 * Math.sin(2 * Math.PI * 440 * time);
  const normal = effect.render(65, tone)[0].slice(-8192);
  assert.ok(rms(normal) > .2);
  effect.set('stop', 1);
  const stopped = effect.render(90, tone)[0];
  assert.ok(rms(stopped.slice(4096, 8192)) > .05);
  assert.ok(spectralPower(stopped.slice(5000, 12000), 440) < .1 * spectralPower(normal, 440));
  assert.ok(rms(stopped.slice(-8192)) < .001);
  effect.set('stop', 0);
  const resumed = effect.render(35, tone)[0].slice(-8192);
  assert.ok(Math.abs(rms(resumed) - rms(normal)) < .02);
});

test('Freeze captures only incoming history, holds it and fades it upon release', async () => {
  const effect = await stereoEffect('granular-freeze');
  effect.set('freeze', 1);
  assert.equal(rms(effect.render(24)[0]), 0);
  effect.set('freeze', 0);
  const playing = effect.render(55, time => 0.5 * Math.sin(2 * Math.PI * 440 * time));
  assert.ok(rms(playing[0]) < .001);
  effect.set('freeze', 1);
  const [left, right] = effect.render(120);
  assert.ok(rms(left.slice(-8192)) > .06);
  assert.ok(Math.abs(rms(left) / rms(right) - 2) < .02);
  effect.set('freeze', 0);
  const released = effect.render(64)[0];
  assert.ok(rms(released.slice(0, 1024)) > .02);
  assert.ok(rms(released.slice(-8192)) < .00001);
  effect.set('freeze', 1);
  assert.ok(rms(effect.render(30)[0]) < .00001);
});

test('Spring has a bounded stereo tail with a hot input', async () => {
  const effect = await stereoEffect('spring-reverb');
  effect.set('dwell', 1);
  effect.set('tone', 1);
  effect.render(30, time => 1.2 * Math.sin(2 * Math.PI * 660 * time), 1);
  const [left, right] = effect.render(160);
  assert.ok(rms(left.slice(1500, 5000)) > .005);
  assert.ok(rms(left.slice(-4096)) < rms(left.slice(1500, 5000)) * .15);
  assert.ok(rms(left.map((value, index) => value - right[index])) > .005);
});

test('Vintage Poly plays a chord, adds controllable sub and PWM, and releases every voice', async () => {
  const dsp = await compile('vintage-poly');
  const output = [new Float32Array(blockSize)];
  function set(voice: number, values: Record<string, number>) {
    for (const [parameter, value] of Object.entries(values)) {
      dsp.setParamValue('/webchordus-vintage-poly/' + parameter + voice, value);
    }
  }
  function render(blocks: number) {
    const samples = new Float32Array(blocks * blockSize);
    for (let block = 0; block < blocks; block++) {
      dsp.compute([], output);
      assert.ok(output[0].every(Number.isFinite));
      samples.set(output[0], block * blockSize);
    }
    return samples;
  }
  function magnitude(samples: Float32Array, frequency: number) {
    let sine = 0;
    let cosine = 0;
    samples.forEach((value, frame) => {
      const phase = 2 * Math.PI * frequency * frame / sampleRate;
      sine += value * Math.sin(phase);
      cosine += value * Math.cos(phase);
    });
    return 2 * Math.hypot(sine, cosine) / samples.length;
  }
  const fundamentals = [375, 468.75, 562.5];
  fundamentals.forEach((frequency, index) => {
    set(index, { frequency, stamp: 1, level: 1, gate: 1, release: 0.43, pwm: 0, sub: 0 });
  });
  render(40);
  const dry = render(4);
  assert.ok(fundamentals.every(frequency => magnitude(dry, frequency) > 0.025));
  set(0, { sub: 1 });
  const withSub = render(4);
  assert.ok(magnitude(withSub, 187.5) > magnitude(dry, 187.5) + 0.05);
  set(0, { pwm: 1 });
  const withPwm = render(4);
  assert.ok(Math.abs(magnitude(withPwm, 750) - magnitude(withSub, 750)) > 0.005);
  fundamentals.forEach((_, index) => set(index, { gate: 0 }));
  assert.ok(rms(render(4)) > 0.015);
  render(45);
  assert.ok(rms(render(4)) < 0.00001);
});

test('the guitar re-tunes a reused voice, damps on release and cuts without a discontinuity', async () => {
  const dsp = await compile('guitar');
  const output = [new Float32Array(blockSize)];
  const set = (values: Record<string, number>) => {
    for (const [parameter, value] of Object.entries(values)) dsp.setParamValue('/webchordus-guitar/' + parameter + '0', value);
  };
  function render(blocks: number): Float32Array {
    const samples = new Float32Array(blocks * blockSize);
    for (let block = 0; block < blocks; block++) {
      dsp.compute([], output);
      assert.ok(output[0].every(Number.isFinite));
      samples.set(output[0], block * blockSize);
    }
    return samples;
  }
  function correlation(samples: Float32Array, period: number): number {
    const previous = samples.slice(0, -period);
    const next = samples.slice(period);
    return previous.reduce((total, sample, index) => total + sample * next[index], 0)
      / (previous.length * rms(previous) * rms(next));
  }

  for (const [index, note] of [36, 57, 81].entries()) {
    const frequency = 440 * 2 ** ((note - 69) / 12);
    set({ frequency, level: 1, stamp: index + 1, gate: 1, release: 0.12 });
    const sample = render(21).slice(2500, 7800);
    assert.ok(rms(sample) > 0.002, 'The string rings after the pick transient');
    assert.ok(correlation(sample, Math.round(sampleRate / frequency)) > 0.8, 'The string follows the new pitch');
  }
  set({ gate: 0 });
  const release = render(16);
  assert.ok(rms(release.slice(0, 2000)) > 0.001);
  assert.ok(release.slice(Math.ceil(0.12 * sampleRate) + 1).every(sample => sample === 0));

  set({ frequency: 220, stamp: 4, gate: 1 });
  const before = render(7);
  set({ gate: 0, cut: 1 });
  const cut = render(1);
  assert.ok(rms(before) > 0.002);
  assert.ok(Math.abs(cut[0] - before.at(-1)!) < 0.045);
  assert.ok(cut.slice(242).every(sample => sample === 0));
});

test('the oscillator holds Sustain at the selected level until the gate ends and plays the full Release', async () => {
  const dsp = await compile('minichord');
  const output = [new Float32Array(blockSize)];
  const set = (values: Record<string, number>) => {
    for (const [parameter, value] of Object.entries(values)) dsp.setParamValue('/minichord/' + parameter + '0', value);
  };
  const measure = (blocks: number) => Array.from({ length: blocks }, () => {
    dsp.compute([], output);
    return rms(output[0]);
  });

  set({ stamp: 1, gate: 1, level: 1, frequency: 375, attack: 0.02, decay: 0.12, sustain: 0.4, release: 0.3 });
  const held = measure(70);
  assert.ok(held[2] > held[0] * 2);
  assert.ok(held[20] < held[2] * 0.6);
  assert.ok(Math.abs(held[20] - held[69]) < 0.0001);
  set({ gate: 0 });
  const tail = measure(32);
  assert.ok(Math.abs(tail[0] - held[69]) < 0.001);
  assert.ok(tail[15] < tail[0] * 0.55 && tail[15] > tail[0] * 0.4);
  assert.ok(tail[27] > 0);
  assert.ok(tail[29] < 0.00001);
});

function spectralPower(samples: Float32Array, frequency: number) {
  let real = 0;
  let imaginary = 0;
  for (let i = 0; i < samples.length; i++) {
    const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length);
    const angle = 2 * Math.PI * i * frequency / sampleRate;
    real += samples[i] * window * Math.cos(angle);
    imaginary += samples[i] * window * Math.sin(angle);
  }
  return real ** 2 + imaginary ** 2;
}

test('Pitch and spring-loaded Bend transpose a held voice independently of Vibrato', async () => {
  const sources = ['minichord', 'guitar'] as const;
  const processors = await Promise.all(sources.map(compile));

  for (const [index, dsp] of processors.entries()) {
    const name = sources[index] === 'guitar' ? 'webchordus-guitar' : 'minichord';
    const output = [new Float32Array(blockSize)];
    const set = (parameter: string, value: number) => dsp.setParamValue('/' + name + '/' + parameter, value);
    function render(blocks: number) {
      const samples = new Float32Array(blocks * blockSize);
      for (let block = 0; block < blocks; block++) {
        dsp.compute([], output);
        samples.set(output[0], block * blockSize);
      }
      return samples;
    }

    set('frequency0', 440);
    set('level0', 1);
    set('stamp0', 1);
    set('gate0', 1);
    render(32);
    const original = render(96);
    assert.ok(spectralPower(original, 440) > 10 * spectralPower(original, 880), name);
    set('pitch', 12);
    render(24);
    const octave = render(96);
    assert.ok(spectralPower(octave, 880) > 100 * spectralPower(octave, 440), name);
    assert.ok(rms(octave) > 0.005, name + ' still sounds after retuning');
    set('bend', -1);
    render(24);
    const bent = render(96);
    assert.ok(spectralPower(bent, 880 * 2 ** (-1 / 12)) > 10 * spectralPower(bent, 880), name + ' bends one semitone');
    set('bend', 0);
    render(24);
    assert.ok(spectralPower(render(96), 880) > 0.8 * spectralPower(octave, 880), name + ' returns to center');
    set('vibrato0', 1);
    render(24);
    const modulated = render(96);
    const sidebands = [1, 2, 3].reduce((total, harmonic) =>
      total + spectralPower(modulated, 880 + harmonic * 5.2) + spectralPower(modulated, 880 - harmonic * 5.2), 0);
    assert.ok(sidebands > spectralPower(octave, 880) * 0.2, name + ' vibrato changes the held note');
  }
});

test('harpsichord registers, pick position and release change the rendered string response', async () => {
  const dsp = await compile('harpsichord');
  const output = [new Float32Array(blockSize)];
  const set = (values: Record<string, number>) => {
    for (const [parameter, value] of Object.entries(values)) {
      dsp.setParamValue('/webchordus-harpsichord/' + parameter, value);
    }
  };
  function render(blocks: number) {
    const samples = new Float32Array(blocks * blockSize);
    for (let block = 0; block < blocks; block++) {
      dsp.compute([], output);
      assert.ok(output[0].every(Number.isFinite));
      samples.set(output[0], block * blockSize);
    }
    return samples;
  }
  function strike(stamp: number, mix: number, pluck: number) {
    set({ frequency0: 220, level0: 1, stamp0: stamp, gate0: 1, attack0: .003, decay0: .28,
      sustain0: .18, release0: .11, octaveRegister0: mix, pluck0: pluck });
    return render(28);
  }
  function quiet() {
    set({ gate0: 0 });
    return render(30);
  }

  const principal = strike(1, 0, .45);
  const tail = quiet();
  const full = strike(2, 1, .45);
  quiet();
  const nearBridge = strike(3, 0, 1);
  quiet();
  const further = strike(4, 0, 0);
  assert.ok(spectralPower(principal, 220) > spectralPower(principal, 213) * 5, '8′ is in tune');
  assert.ok(spectralPower(full, 440) > spectralPower(principal, 440) * 1.15, '4′ reinforces the octave');
  const brightness = (samples: Float32Array) => spectralPower(samples, 1320) / spectralPower(samples, 220);
  assert.ok(brightness(nearBridge) > brightness(further) * 2, 'Pick position changes the harmonic balance');
  assert.ok(rms(tail.slice(0, 512)) > .0001, 'Release has an audible tail');
  assert.ok(rms(tail.slice(-512)) < .00001, 'The release becomes quiet');
});

test('Dub Resonator plays in tune, retriggers and shapes the attack and ringing independently', async () => {
  const dsp = await compile('dub-resonator');
  const output = [new Float32Array(blockSize)];
  const set = (values: Record<string, number>) => {
    for (const [parameter, value] of Object.entries(values)) {
      dsp.setParamValue('/webchordus-dub-resonator/' + parameter, value);
    }
  };
  function render(blocks: number) {
    const samples = new Float32Array(blocks * blockSize);
    for (let block = 0; block < blocks; block++) {
      dsp.compute([], output);
      assert.ok(output[0].every(Number.isFinite));
      samples.set(output[0], block * blockSize);
    }
    return samples;
  }
  let stamp = 0;
  function hit(frequency: number, controls: Record<string, number> = {}) {
    set({ frequency0: frequency, level0: 1, stamp0: ++stamp, gate0: 1, strike0: .35, damp0: .45, ring0: 1,
      attack0: .008, decay0: .165, sustain0: .62, release0: .42, ...controls });
    return render(24);
  }
  function inTune(samples: Float32Array, target: number) {
    let peak = { cents: 0, power: 0 };
    for (let cents = -80; cents <= 80; cents += 2) {
      const power = spectralPower(samples, target * 2 ** (cents / 1200));
      if (power > peak.power) peak = { cents, power };
    }
    assert.ok(Math.abs(peak.cents) <= 8, 'Pitch error at ' + target.toFixed(1) + ' Hz: ' + peak.cents + ' cents');
  }
  const low = hit(110);
  inTune(low.slice(2048), 110);
  assert.ok(rms(low.slice(2048)) > .002);
  const high = hit(440);
  inTune(high.slice(2048), 440);
  const repeated = hit(440);
  assert.ok(rms(repeated.slice(512, 2048)) > .6 * rms(high.slice(512, 2048)), 'A held gate can retrigger');
  set({ pitch: 12 });
  inTune(render(24).slice(4096), 880);
  set({ bend: 1 });
  inTune(render(24).slice(4096), 880 * 2 ** (1 / 12));

  set({ pitch: 0, bend: 0 });
  render(12);
  const bright = hit(220, { damp0: 0 });
  const muted = hit(220, { damp0: 1 });
  const overtones = (samples: Float32Array) =>
    [4, 5, 6, 7].reduce((power, partial) => power + spectralPower(samples, 220 * partial), 0);
  assert.ok(overtones(bright.slice(5000)) > 2 * overtones(muted.slice(5000)), 'Damp absorbs upper partials');
  const impact = (samples: Float32Array) => overtones(samples.slice(0, 1024));
  assert.ok(impact(hit(220, { strike0: 1 })) > 1.15 * impact(hit(220, { strike0: 0 })), 'Strike changes the attack');
  assert.ok(rms(hit(220, { level0: 1.4 })) > 3 * rms(hit(220, { level0: .35 })), 'Velocity shapes the excitation');
  const long = hit(220);
  const short = hit(220, { ring0: 0 });
  assert.ok(rms(long.slice(-2048)) > 3 * rms(short.slice(-2048)), 'Ring sets the length of the resonance');

  hit(220);
  const decay = render(240);
  assert.ok(rms(decay.slice(-2048)) < rms(decay.slice(0, 2048)) * .04, 'Maximum feedback still decays');
  hit(220);
  set({ gate0: 0 });
  const tail = render(48);
  assert.ok(rms(tail.slice(0, 2048)) > .001, 'Release stays audible');
  assert.ok(rms(tail.slice(-2048)) < .00001, 'The release becomes quiet');
});

test('Nocturne detunes the side voices and delays vibrato until after the attack', async () => {
  const dsp = await compile('nocturne');
  const output = [new Float32Array(blockSize)];
  let stamp = 0;
  const set = (values: Record<string, number>) => {
    for (const [parameter, value] of Object.entries(values)) {
      dsp.setParamValue('/webchordus-nocturne/' + parameter, value);
    }
  };
  function render(blocks: number) {
    const samples = new Float32Array(blocks * blockSize);
    for (let block = 0; block < blocks; block++) {
      dsp.compute([], output);
      assert.ok(output[0].every(Number.isFinite));
      samples.set(output[0], block * blockSize);
    }
    return samples;
  }
  function hit(frequency: number, spread: number, bloom: number) {
    set({ frequency0: frequency, level0: 1, stamp0: ++stamp, gate0: 1, attack0: .32,
      decay0: .36, sustain0: .75, release0: 1.5, spread0: spread, bloom0: bloom });
    return render(114);
  }
  const center = hit(880, 0, 1).slice(10000, 43000);
  const wide = hit(880, 1, 1).slice(10000, 43000);
  const top = 880 * 2 ** (22 / 1200);
  assert.ok(spectralPower(wide, 880) > 0.06 * spectralPower(center, 880), 'There is a central saw');
  assert.ok(spectralPower(wide, top) > 10 * spectralPower(center, top), 'Spread adds detuned partials');

  const late = hit(440, 0, 1);
  const early = hit(440, 0, 0);
  const sidebands = (samples: Float32Array) =>
    (spectralPower(samples, 440 - 5.1) + spectralPower(samples, 440 + 5.1)) / spectralPower(samples, 440);
  assert.ok(sidebands(early.slice(1600, 17600)) < .3, 'Vibrato waits through Attack');
  assert.ok(sidebands(early.slice(38000, 57500)) > 5 * sidebands(late.slice(38000, 57500)), 'Bloom shifts the onset of vibrato');
  set({ gate0: 0 });
  const release = render(150);
  assert.ok(rms(release.slice(14000, 22000)) > .005, 'The held voice releases gradually');
  assert.equal(rms(release.slice(-2048)), 0);
});

test('Shimmer layers the upper octave and remains bounded at maximum feedback', async () => {
  const [clean, shimmer] = await Promise.all([compile('shimmer'), compile('shimmer')]);
  const input = [new Float32Array(blockSize), new Float32Array(blockSize)];
  const output = [new Float32Array(blockSize), new Float32Array(blockSize)];
  const frequency = 375;
  const toneBlocks = 80;
  const tailBlocks = 560;
  function response(dsp: FaustMonoWebAudioDsp, feedback: number) {
    dsp.setParamValue('/webchordus-shimmer/feedback', feedback);
    const samples = new Float32Array((toneBlocks + tailBlocks) * blockSize);
    let peak = 0;
    for (let block = 0; block < toneBlocks + tailBlocks; block++) {
      for (let i = 0; i < blockSize; i++) {
        const sample = Math.sin(2 * Math.PI * frequency * (block * blockSize + i) / sampleRate);
        input[0][i] = block < toneBlocks ? 0.35 * sample : 0;
      }
      dsp.compute(input, output);
      for (const channel of output) {
        for (const value of channel) {
          assert.ok(Number.isFinite(value));
          peak = Math.max(peak, Math.abs(value));
        }
      }
      samples.set(output[0], block * blockSize);
    }
    return { peak, samples };
  }
  const baseline = response(clean, 0).samples.slice(20 * blockSize, toneBlocks * blockSize);
  const { peak, samples } = response(shimmer, 1);
  const layered = samples.slice(20 * blockSize, toneBlocks * blockSize);
  assert.ok(spectralPower(layered, frequency * 2) > 10 * spectralPower(baseline, frequency * 2));
  assert.ok(rms(samples.slice(90 * blockSize, 115 * blockSize)) > 0.0001, 'The return rings after the input ends');
  assert.ok(rms(samples.slice(-20 * blockSize)) < 0.001, 'The feedback loop decays');
  assert.ok(peak < 1, 'The wet signal remains bounded');
});
