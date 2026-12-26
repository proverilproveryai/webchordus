#pragma once
#include <filesystem>
#include <string>

namespace webchordus {
struct LanAddress {
    std::string ip;
    unsigned interfaceIndex = 0;
};
LanAddress lanAddress();
std::filesystem::path webAssets();
std::string hex(const unsigned char* bytes, std::size_t length);
std::string secret();
std::string digest(const std::string& value);
}
