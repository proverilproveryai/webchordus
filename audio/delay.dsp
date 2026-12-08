declare name "webchordus-delay";
import("stdfaust.lib");

delayTime = hslider("delayTime", 0.375, 0.005, 3, 0.001);
feedback = hslider("feedback", 0.35, 0, 0.75, 0.001) : si.smoo;
// A smoothed fractional delay and crossed stereo feedback, as in Spyro.
echo(l, r) = (l, r * 0.25) : ((si.bus(2), si.bus(2) :> si.bus(2)) : delay) ~ (ro.cross(2) : par(i, 2, *(feedback)))
with {
  samples = delayTime * ma.SR : si.smooth((ba.time > 0) * ba.tau2pole(0.10)) : max(1);
  delay = par(i, 2, de.fdelay(576000, samples) : fi.lowpass(1, 5000));
};

process = echo;
