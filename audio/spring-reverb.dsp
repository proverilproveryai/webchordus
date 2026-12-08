declare name "webchordus-spring-reverb";
import("stdfaust.lib");

dwell = hslider("dwell", 0.48, 0, 1, 0.01) : si.smoo;
tone = hslider("tone", 0.5, 0, 1, 0.01) : si.smoo;
spring(index) = re.springreverb(0.08 + 0.84 * dwell, 0.8, tone, 0.48, index);
process = spring(0), spring(1);
