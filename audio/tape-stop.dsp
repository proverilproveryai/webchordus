declare name "webchordus-tape-stop";
import("stdfaust.lib");

seconds = hslider("time", 0.48, 0.15, 1.4, 0.001);
stop = button("stop");

process = ef.tapeStop(2, 3, 524288, int(0.025 * ma.SR), 1.0, 1.0, seconds * ma.SR, stop);
