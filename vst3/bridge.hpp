#pragma once

#include "hardware.hpp"

#include <array>
#include <filesystem>
#include <memory>
#include <string>

namespace webchordus {
struct Settings {
    Routing routing;
    std::array<int, defaultMidiChannels.size()> channels = defaultMidiChannels;
    bool lanEnabled = false;
    std::string pairedDigest;
    int outputMode = 0;
};

class Bridge {
public:
    explicit Bridge(Performance& performance, Hardware& hardware);
    ~Bridge();
    std::string open(const std::filesystem::path& assets);
    Settings settings() const;
    void restore(const Settings& settings);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};
}
