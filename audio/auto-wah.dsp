declare name "webchordus-auto-wah";
import("stdfaust.lib");

sensitivity = hslider("sensitivity", 0.5, 0, 1, 0.01) : si.smoo;
depth = hslider("depth", 0.65, 0, 1, 0.01) : si.smoo;

wah(left, right) = (left : ve.crybaby(position)), (right : ve.crybaby(position))
with {
  level = max(abs(left), abs(right)) : an.amp_follower_ar(0.008, 0.11);
  position = 0.1 + depth * min(1.0, level * pow(12, sensitivity));
};

process = wah;
