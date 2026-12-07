declare name "webchordus-dub-resonator";
import("stdfaust.lib");
voiceControls = library("voice.lib");

frequency(i) = hslider("frequency%i", 440, 1, 20000, 0.001);
level(i) = hslider("level%i", 0, 0, 2, 0.001);
stamp(i) = hslider("stamp%i", 0, 0, 1048575, 1);
gate(i) = hslider("gate%i", 0, 0, 1, 1);
cut(i) = hslider("cut%i", 0, 0, 1, 1);
strike(i) = hslider("strike%i", 0.35, 0, 1, 0.01);
damp(i) = hslider("damp%i", 0.45, 0, 1, 0.01);
ring(i) = hslider("ring%i", 0.42, 0, 1, 0.01);

resonator(excitation, period, age, damping, seconds) =
  excitation : (+ : de.fdelay(8192, length) : *(fresh)) ~ feedback
with {
  // The feedback path adds one sample and the symmetric filter adds another.
  length = period - 2;
  fresh = age >= ceil(length);
  loss = pow(0.001, period / (seconds * ma.SR));
  feedback(x) = (damping * (x + x'') + (1 - 2 * damping) * x') * loss;
};

voice(i) = (0.38 * body + 0.05 * excitation) * level(i)
  * voiceControls.adsr(i, gate(i) > 0, reset) * voiceControls.fade(cut(i))
with {
  reset = stamp(i) != (stamp(i))';
  age = (+(1) : min(8192) : *(1 - reset)) ~ _;
  period = max(6.0, min(8191.0, ma.SR / (frequency(i) * voiceControls.pitchRatio)));
  velocity = min(1.0, level(i) * 0.71);
  hardness = 0.72 * strike(i) + 0.28 * velocity;
  brightness = min(ma.SR * 0.2, 600 * pow(12, hardness));
  burst = max(0.0, 1 - age / (0.012 * ma.SR));
  click = max(0.0, 1 - age / ((0.0018 - 0.0012 * hardness) * ma.SR));
  excitation = (no.noise : fi.lowpass(1, brightness)) * (0.09 + 0.2 * hardness) * burst * burst
    + (0.075 + 0.16 * hardness) * click;
  body = resonator(excitation, period, age, 0.02 + 0.21 * damp(i), 0.15 * pow(16, ring(i)));
};

process = sum(i, 16, voice(i)) : fi.highpass(1, 30);
