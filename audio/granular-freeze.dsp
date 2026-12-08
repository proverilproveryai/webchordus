declare name "webchordus-granular-freeze";
import("stdfaust.lib");

freeze = button("freeze");
grain = hslider("grain", 0.06, 0.02, 0.15, 0.001) : si.smoo;
size = 96000;
span = min(size, int(0.5 * ma.SR));
blend = freeze : si.smooth(ba.tau2pole(0.02));
writeHold = int(freeze | (blend > 0.002));
head = (+(1 - writeHold) : %(span)) ~ _;
anchor = head : ba.sAndH(freeze > freeze');
writeIndex = select2(writeHold, head, size);

// Four staggered readers share the snapshot. Writes go to a spare cell
// while held, so the captured audio stays fixed until release.
capture(x) = 0.5 * blend * sum(i, 4, reader(i))
with {
  phase(i) = ma.frac(os.phasor(1, 1 / max(0.02, grain)) + i * 0.25);
  scan = os.phasor(1, 1.34);
  start(i) = ma.frac(scan + 0.173 * i + 0.019 * i * i) : ba.sAndH(phase(i) < phase(i)' | (freeze > freeze'));
  position(i) = (anchor + 1 + int(start(i) * span + phase(i) * grain * ma.SR)) % span;
  window(i) = 0.5 - 0.5 * cos(2 * ma.PI * phase(i));
  reader(i) = rwtable(size + 1, 0.0, writeIndex, x, position(i)) * window(i);
};

process = capture, capture;
