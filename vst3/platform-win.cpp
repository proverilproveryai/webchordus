#include "platform.hpp"
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#include <bcrypt.h>
#include <array>
#include <vector>

extern "C" IMAGE_DOS_HEADER __ImageBase;

namespace webchordus {
std::filesystem::path webAssets()
{
    std::wstring path(32768, L'\0');
    auto size = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), path.data(), DWORD(path.size()));
    if (!size || size >= path.size()) return {};
    path.resize(size);
    return std::filesystem::path(path).parent_path().parent_path() / L"Resources" / L"web";
}

std::string secret()
{
    std::array<unsigned char, 32> bytes{};
    if (BCryptGenRandom(nullptr, bytes.data(), ULONG(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) < 0) return {};
    return hex(bytes.data(), bytes.size());
}

std::string digest(const std::string& value)
{
    std::array<unsigned char, 32> bytes{};
    if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0,
            reinterpret_cast<PUCHAR>(const_cast<char*>(value.data())), ULONG(value.size()),
            bytes.data(), ULONG(bytes.size())) < 0) return {};
    return hex(bytes.data(), bytes.size());
}

LanAddress lanAddress()
{
    ULONG size = 16384;
    std::vector<unsigned char> data(size);
    for (int attempt = 0; attempt < 3; ++attempt) {
        data.resize(size);
        auto* list = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(data.data());
        auto result = GetAdaptersAddresses(AF_INET, GAA_FLAG_INCLUDE_GATEWAYS, nullptr, list, &size);
        if (result == ERROR_BUFFER_OVERFLOW) continue;
        if (result != NO_ERROR) return {};
        LanAddress best;
        unsigned long metric = ~0UL;
        bool gateway = false;
        for (auto* a = list; a; a = a->Next) {
            if (a->OperStatus != IfOperStatusUp ||
                (a->IfType != IF_TYPE_ETHERNET_CSMACD && a->IfType != IF_TYPE_IEEE80211)) continue;
            bool routed = a->FirstGatewayAddress != nullptr;
            if (gateway != routed ? gateway : a->Ipv4Metric >= metric) continue;
            for (auto* u = a->FirstUnicastAddress; u; u = u->Next) {
                if (u->DadState != IpDadStatePreferred) continue;
                auto ip = reinterpret_cast<sockaddr_in*>(u->Address.lpSockaddr)->sin_addr;
                auto n = ntohl(ip.s_addr);
                if ((n >> 24) != 10 && (n >> 20) != 0xac1 && (n >> 16) != 0xc0a8) continue;
                char text[INET_ADDRSTRLEN]{};
                if (!InetNtopA(AF_INET, &ip, text, sizeof(text))) continue;
                best = {text, a->IfIndex};
                gateway = routed;
                metric = a->Ipv4Metric;
                break;
            }
        }
        return best;
    }
    return {};
}
}
