#pragma once

#include <dns_sd.h>

namespace webchordus {

inline constexpr char lanHostname[] = "webchordus.local";
inline constexpr int lanHomePort = 8765;
inline constexpr char lanHomeUrl[] = "http://webchordus.local:8765/";

class LanName {
public:
    enum Status { Idle, Probing, Ready, Conflict, Unavailable };

    LanName() = default;
    LanName(const LanName&) = delete;
    LanName& operator=(const LanName&) = delete;
    ~LanName() { stop(); }
    void start(const char* ipv4, unsigned interfaceIndex);
    void update();
    void stop();
    Status status() const { return state; }

private:
    static void DNSSD_API registered(DNSServiceRef, DNSRecordRef, DNSServiceFlags,
                                     DNSServiceErrorType error, void* context);
    DNSServiceRef connection = nullptr;
    Status state = Idle;
};

}
