#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace webchordus {

struct RetriggerSettings {
    bool enabled = false;
    int rhythm = 2;
    int velocity = 0;
    int depth = 50;
    int seed = 1;

    bool operator==(const RetriggerSettings& other) const
    {
        return enabled == other.enabled && rhythm == other.rhythm && velocity == other.velocity &&
            depth == other.depth && seed == other.seed;
    }
};

inline constexpr std::array<double, 7> retriggerDivisions{1, .5, .25, .125, .0625, 1.0 / 3, 1.0 / 6};
inline constexpr std::array<std::uint16_t, 3> retriggerPatterns{
    (1 << 0) | (1 << 3) | (1 << 6) | (1 << 8) | (1 << 11) | (1 << 14),
    (1 << 0) | (1 << 4) | (1 << 8) | (1 << 10) | (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15),
    (1 << 0) | (1 << 2) | (1 << 3) | (1 << 8) | (1 << 11) | (1 << 13) | (1 << 15),
};

struct RetriggerHit {
    double beat;
    double gap;
};

inline RetriggerHit nextRetriggerHit(int rhythm, double from, double barStart, double barLength)
{
    if (rhythm < static_cast<int>(retriggerDivisions.size())) {
        const double division = retriggerDivisions[rhythm];
        return {std::ceil(from / division) * division, division};
    }

    const double position = barLength / 16;
    const auto pattern = retriggerPatterns[rhythm - retriggerDivisions.size()];
    auto index = static_cast<std::int64_t>(std::ceil((from - barStart) / position));
    const auto hasHit = [pattern](std::int64_t step) { return (pattern & (1u << (step & 15))) != 0; };
    while (!hasHit(index)) ++index;
    int gap = 1;
    while (!hasHit(index + gap)) ++gap;
    return {barStart + index * position, gap * position};
}

inline int retriggerVelocity(const RetriggerSettings& settings, int base, int pitch,
                             double beat, double barStart, double barLength)
{
    if (settings.velocity == 0 || settings.depth == 0) return base;
    const double inBar = (beat - barStart) / barLength;
    const double phase = inBar - std::floor(inBar + 1e-10);
    const auto step = static_cast<std::uint32_t>(std::llround(phase * 768));
    auto random = static_cast<std::uint32_t>(settings.seed) ^ (step * 0x9e3779b9u) ^
        (static_cast<std::uint32_t>(pitch + 1) * 0x85ebca6bu);
    random ^= random >> 16;
    random *= 0x7feb352du;
    random ^= random >> 15;
    const double variation = (static_cast<int>(random % 17) - 8);
    const double quarter = phase * barLength;
    const double shape = settings.velocity == 1
        ? (step == 0 ? 28 : std::abs(quarter - std::round(quarter)) < 1e-8 ? 12 : -24)
        : 34 * std::cos(6.283185307179586 * (phase - (pitch % 8) / 8.0));
    return std::clamp(base + static_cast<int>(std::lround((shape + variation) * settings.depth / 100)), 1, 127);
}

}
