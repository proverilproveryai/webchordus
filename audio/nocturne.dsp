declare name "webchordus-nocturne";
import("stdfaust.lib");
voiceControls = library("voice.lib");

frequency(i) = hslider("frequency%i", 440, 1, 20000, 0.001);
level(i) = hslider("level%i", 0, 0, 2, 0.001);
stamp(i) = hslider("stamp%i", 0, 0, 1048575, 1);
gate(i) = hslider("gate%i", 0, 0, 1, 1);
cut(i) = hslider("cut%i", 0, 0, 1, 1);
spread(i) = hslider("spread%i", 0.48, 0, 1, 0.01);
bloom(i) = hslider("bloom%i", 0.55, 0, 1, 0.01);
tone(i) = hslider("tone%i", 0.45, 0, 1, 0.01);

voice(i) = filtered * level(i) * voiceControls.adsr(i, gate(i) > 0, reset) * voiceControls.fade(cut(i))
with {
  reset = stamp(i) != (stamp(i))';
  age = ((+(1) : min(4 * ma.SR) : *(1 - reset)) ~ _) / ma.SR;
  delay = voiceControls.attack(i) + 0.05 + 0.85 * bloom(i);
  depth = 14 * min(1, max(0, age - delay) / 0.45);
  frequencyAt(cents) = min(0.45 * ma.SR, f * pow(2, cents / 1200));
  f = frequency(i) * voiceControls.pitchRatio * pow(2, depth * os.osc(5.1) / 1200);
  detune = 22 * spread(i);
  center = 0.38 * os.sawN(3, frequencyAt(0));
  inner = 0.19 * (os.sawN(3, frequencyAt(-0.5 * detune)) + os.sawN(3, frequencyAt(0.5 * detune)));
  outer = 0.12 * (os.sawN(3, frequencyAt(-detune)) + os.sawN(3, frequencyAt(detune)));
  velocity = min(1, level(i) * 0.71);
  cutoff = min(0.4 * ma.SR, 390 * pow(16, tone(i)) * (0.8 + 0.55 * velocity));
  filtered = (center + inner + outer) : fi.lowpass(4, cutoff) : *(0.145);
};

process = sum(i, 16, voice(i));
