#include "platform.hpp"
#include <CoreFoundation/CoreFoundation.h>
#include <CommonCrypto/CommonDigest.h>
#include <Security/Security.h>
#include <array>
#include <cstring>
#include <ifaddrs.h>
#include <net/if.h>
#include <arpa/inet.h>

extern CFBundleRef ghInst;

namespace webchordus {
std::filesystem::path webAssets()
{
    const auto bundle = ghInst;
    if (!bundle) return {};
    const auto url = CFBundleCopyResourcesDirectoryURL(bundle);
    if (!url) return {};
    std::array<UInt8, 4096> path{};
    const auto valid = CFURLGetFileSystemRepresentation(url, true, path.data(), path.size());
    CFRelease(url);
    return valid ? std::filesystem::path(reinterpret_cast<const char*>(path.data())) / "web" : std::filesystem::path{};
}

std::string secret()
{
    std::array<unsigned char, 32> bytes{};
    if (SecRandomCopyBytes(kSecRandomDefault, bytes.size(), bytes.data()) != errSecSuccess) return {};
    return hex(bytes.data(), bytes.size());
}

std::string digest(const std::string& value)
{
    std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> bytes{};
    CC_SHA256(value.data(), static_cast<CC_LONG>(value.size()), bytes.data());
    return hex(bytes.data(), bytes.size());
}

LanAddress lanAddress()
{
    ifaddrs* interfaces = nullptr;
    if (getifaddrs(&interfaces) != 0) return {};
    LanAddress address;
    for (auto* entry = interfaces; entry; entry = entry->ifa_next) {
        if (!entry->ifa_addr || entry->ifa_addr->sa_family != AF_INET ||
            !(entry->ifa_flags & IFF_UP) || (entry->ifa_flags & IFF_LOOPBACK) ||
            std::strncmp(entry->ifa_name, "en", 2) != 0) continue;
        const auto ip = reinterpret_cast<const sockaddr_in*>(entry->ifa_addr)->sin_addr;
        const auto numeric = ntohl(ip.s_addr);
        if ((numeric >> 24) != 10 && (numeric >> 20) != 0xac1 && (numeric >> 16) != 0xc0a8) continue;
        char buffer[INET_ADDRSTRLEN]{};
        if (inet_ntop(AF_INET, &ip, buffer, sizeof(buffer))) {
            address = {buffer, if_nametoindex(entry->ifa_name)};
            break;
        }
    }
    freeifaddrs(interfaces);
    return address;
}

}
