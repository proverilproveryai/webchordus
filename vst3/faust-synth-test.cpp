#include "faust-synth.hpp"
#include "pluginterfaces/vst/ivstaudioprocessor.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <stdexcept>

using namespace Steinberg::Vst;
using namespace webchordus;

int main()
{
    try {
        FaustSynth synth;
        constexpr int frames = 512;
        std::array<float, frames> left{}, right{};
        float* channels[]{left.data(), right.data()};
        AudioBusBuffers buffer;
        buffer.numChannels = 2;
        buffer.channelBuffers32 = channels;
        ProcessData data;
        data.numSamples = frames;
        data.numOutputs = 1;
        data.outputs = &buffer;
        for (const int rate : {44100, 48000, 96000}) {
            synth.prepare(rate);
            left.fill(0);
            right.fill(0);
            synth.beginBlock();
            synth.push({true, padboardPart, 0, 60, 100, 1, 0});
            synth.render(data, 0, 1);
            if (std::any_of(left.begin(), left.end(), [](float value) { return value != 0.f; }))
                throw std::runtime_error("Padboard must stay on the MIDI output");
            synth.beginBlock();
            synth.push({true, 0, 0, 60, 100, 1, 128});
            synth.push({true, 1, 1, 67, 100, 2, 128});
            synth.render(data, 0, 1);
            if (std::any_of(left.begin(), left.begin() + 128, [](float value) { return value != 0.f; }))
                throw std::runtime_error("DSP rendered before its attack offset");
            if (std::none_of(left.begin() + 128, left.end(), [](float value) { return std::abs(value) > 0.0001f; }) ||
                left != right) throw std::runtime_error("Expected audio on both stereo channels");
            const auto peak = std::max_element(left.begin(), left.end());
            if (!std::isfinite(*peak) || *peak > 0.98f) throw std::runtime_error("Invalid output");
            synth.beginBlock();
            synth.push({false, 0, 0, 60, 0, 1, 0});
            synth.push({false, 1, 1, 67, 0, 2, 0});
            synth.render(data, 0, 1);
            synth.beginBlock();
            for (int rendered = 0; rendered < rate; rendered += frames) synth.render(data, 0, 1);
            if (std::any_of(left.begin(), left.end(), [](float value) { return std::abs(value) > 0.000001f; }))
                throw std::runtime_error("DSP still playing after release");
        }
        std::cout << "Native Faust attack offset, stereo output and release verified at 44.1/48/96 kHz.\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
