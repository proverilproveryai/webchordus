declare name "webchordus-guitar";
import("stdfaust.lib");
voiceControls = library("voice.lib");

frequency(i) = hslider("frequency%i", 440, 1, 20000, 0.001);
level(i) = hslider("level%i", 0, 0, 2, 0.001);
stamp(i) = hslider("stamp%i", 0, 0, 1048575, 1);
gate(i) = hslider("gate%i", 0, 0, 1, 1);
cut(i) = hslider("cut%i", 0, 0, 1, 1);

// Excite a string and read it through a pickup comb. The shared preamp
// and cabinet are downstream of polyphony and module routing.
voice(i) = tone * level(i) * voiceControls.adsr(i, pressed, reset) * voiceControls.fade(cut(i))
with {
  reset = stamp(i) != (stamp(i))';
  pressed = gate(i) > 0;
  f = frequency(i) * voiceControls.pitchRatio * voiceControls.vibratoRatio(i);
  age = (+(1) : min(8192) : *(1 - reset)) ~ _;
  period = min(8191, max(6, ma.SR / f));
  pick = max(0, 1 - age / (0.0016 * ma.SR));
  noise = no.noise : fi.highpass(1, 800) : fi.lowpass(1, 5500);
  excite = pick * (0.33 + 0.18 * noise);
  length = period - 2;
  string = excite : (+ : de.fdelay(8192, length) : *(age >= ceil(length))) ~ loss;
  loss(x) = (0.065 * (x + x'') + 0.87 * x') * pow(0.001, period / (4.2 * ma.SR));
  pickup = string - 0.68 * (string : de.fdelay(4096, 0.19 * period));
  // A small sustained component models amplified string feedback and keeps
  // the fundamental present through bends faster than the loop can retune.
  body = 0.085 * os.osc(f);
  tone = (0.56 * pickup + 0.035 * pick * noise + body) : fi.highpass(1, 58) : fi.lowpass(1, 6400);
};

process = sum(i, 16, voice(i));
