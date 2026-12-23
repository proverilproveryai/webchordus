#include "lan-name.hpp"

#include <arpa/inet.h>
#include <poll.h>

namespace webchordus {

void LanName::start(const char* ipv4, unsigned interfaceIndex)
{
    stop();
    in_addr address{};
    if (!interfaceIndex || inet_pton(AF_INET, ipv4, &address) != 1 ||
        DNSServiceCreateConnection(&connection) != kDNSServiceErr_NoError) {
        state = Unavailable;
        return;
    }
    DNSRecordRef record = nullptr;
    state = Probing;
    const auto error = DNSServiceRegisterRecord(connection, &record, kDNSServiceFlagsUnique,
        interfaceIndex, lanHostname, kDNSServiceType_A, kDNSServiceClass_IN,
        sizeof(address), &address, 120, registered, this);
    if (error != kDNSServiceErr_NoError) {
        stop();
        registered(nullptr, nullptr, 0, error, this);
    }
}

void LanName::update()
{
    if (!connection) return;
    pollfd input{DNSServiceRefSockFD(connection), POLLIN, 0};
    if (poll(&input, 1, 0) <= 0) return;
    if ((input.revents & POLLIN) && DNSServiceProcessResult(connection) == kDNSServiceErr_NoError &&
        (state == Probing || state == Ready)) return;
    const auto reason = state == Conflict ? Conflict : Unavailable;
    stop();
    state = reason;
}

void LanName::stop()
{
    if (connection) DNSServiceRefDeallocate(connection);
    connection = nullptr;
    state = Idle;
}

void DNSSD_API LanName::registered(DNSServiceRef, DNSRecordRef, DNSServiceFlags,
                                   DNSServiceErrorType error, void* context)
{
    auto& self = *static_cast<LanName*>(context);
    self.state = error == kDNSServiceErr_NoError ? Ready :
        error == kDNSServiceErr_NameConflict ? Conflict : Unavailable;
}

}
