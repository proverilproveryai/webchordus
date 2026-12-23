#pragma once

#ifdef WEBCHORDUS_NATIVE_FAUST
#include "performance.hpp"

#include <memory>

namespace Steinberg::Vst { struct ProcessData; }

namespace webchordus {
class FaustSynth {
public:
    FaustSynth();
    ~FaustSynth();
    void prepare(double sampleRate);
    void clear();
    void releasePlayback();
    void beginBlock();
    void push(const OutputNote& note);
    void render(Steinberg::Vst::ProcessData& data, int upperChannel, int lowerChannel);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};
}
#endif
