#include "lan-name.hpp"
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <shlobj.h>
#include <filesystem>

namespace webchordus {
// Bonjour's public DNS-SD ABI. LAN by IPv4 remains available without Bonjour.
struct LanName::Bonjour {
    using Reply = void (WINAPI*)(void*, void*, unsigned, int, void*);
    HMODULE library = nullptr;
    void* service = nullptr;
    int (WINAPI* create)(void**) = nullptr;
    int (WINAPI* publish)(void*, void**, unsigned, unsigned, const char*, unsigned short,
        unsigned short, unsigned short, const void*, unsigned, Reply, void*) = nullptr;
    int (WINAPI* descriptor)(void*) = nullptr;
    int (WINAPI* process)(void*) = nullptr;
    void (WINAPI* release)(void*) = nullptr;

    bool load()
    {
        library = LoadLibraryExW(L"dnssd.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!library) {
            PWSTR path = nullptr;
            if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFiles, 0, nullptr, &path))) return false;
            auto file = std::filesystem::path(path) / L"Bonjour" / L"dnssd.dll";
            CoTaskMemFree(path);
            library = LoadLibraryExW(file.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        }
        if (!library) return false;
        create = reinterpret_cast<decltype(create)>(GetProcAddress(library, "DNSServiceCreateConnection"));
        publish = reinterpret_cast<decltype(publish)>(GetProcAddress(library, "DNSServiceRegisterRecord"));
        descriptor = reinterpret_cast<decltype(descriptor)>(GetProcAddress(library, "DNSServiceRefSockFD"));
        process = reinterpret_cast<decltype(process)>(GetProcAddress(library, "DNSServiceProcessResult"));
        release = reinterpret_cast<decltype(release)>(GetProcAddress(library, "DNSServiceRefDeallocate"));
        return create && publish && descriptor && process && release;
    }

    static void WINAPI registered(void*, void*, unsigned, int error, void* context)
    {
        static_cast<LanName*>(context)->state = !error ? Ready : error == -65548 ? Conflict : Unavailable;
    }
    ~Bonjour() {
        if (service) release(service);
        if (library) FreeLibrary(library);
    }
};

void LanName::start(const char* ip, unsigned index)
{
    stop();
    connection = new Bonjour;
    in_addr address{};
    if (!index || InetPtonA(AF_INET, ip, &address) != 1 || !connection->load() ||
        connection->create(&connection->service)) {
        stop();
        state = Unavailable;
        return;
    }
    void* record = nullptr;
    state = Probing;
    // kDNSServiceFlagsUnique, A record, IN class.
    int result = connection->publish(connection->service, &record, 32, index, lanHostname,
        1, 1, sizeof(address), &address, 120, Bonjour::registered, this);
    if (result) {
        stop();
        Bonjour::registered(nullptr, nullptr, 0, result, this);
    }
}

void LanName::update()
{
    if (!connection) return;
    WSAPOLLFD fd{SOCKET(connection->descriptor(connection->service)), POLLRDNORM, 0};
    int ready = WSAPoll(&fd, 1, 0);
    if (!ready) return;
    if (ready > 0 && (fd.revents & POLLRDNORM) && !connection->process(connection->service)
        && (state == Probing || state == Ready)) return;
    auto reason = state == Conflict ? Conflict : Unavailable;
    stop();
    state = reason;
}

void LanName::stop()
{
    delete connection;
    connection = nullptr;
    state = Idle;
}
}
