#include "editor.hpp"
#include "public.sdk/source/common/pluginview.h"
#include <windows.h>
#include <commctrl.h>
#include <shlobj.h>
#include <wrl.h>
#include <WebView2.h>
#include <algorithm>
#include <cstring>
#include <filesystem>

namespace webchordus {
namespace {
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

// One child per editor. All WebView2 callbacks execute on the host's UI STA.
// Reopening an editor must not revive the previous controller.
struct Surface : std::enable_shared_from_this<Surface> {
    HWND window = nullptr;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> web;
    std::shared_ptr<EditorEndpoint> endpoint;
    int attempts = 0;

    void error(const wchar_t* text)
    {
        KillTimer(window, 1);
        if (controller) controller->put_IsVisible(FALSE);
        SetWindowTextW(window, text);
    }

    void size()
    {
        RECT bounds{};
        if (controller && GetClientRect(window, &bounds)) {
            controller->put_Bounds(bounds);
            controller->NotifyParentWindowPositionChanged();
        }
    }

    void navigate()
    {
        if (!web) return;
        std::string url;
        {
            std::lock_guard lock(endpoint->mutex);
            url = endpoint->url;
        }
        if (url.empty() && ++attempts < 80) return;
        KillTimer(window, 1);
        const auto suffix = url.find("/#editor=");
        if (url.rfind("http://127.0.0.1:", 0) != 0 || suffix == std::string::npos ||
            suffix <= 17 || url.find_first_not_of("0123456789", 17) != suffix) {
            error(L"Нет связи с локальным сервером webchordus.");
            return;
        }
        std::wstring address(url.begin(), url.end());
        const auto origin = address.substr(0, suffix + 1);
        EventRegistrationToken token{};
        auto weak = weak_from_this();
        web->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
            [weak](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
                COREWEBVIEW2_PROCESS_FAILED_KIND kind{};
                args->get_ProcessFailedKind(&kind);
                if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED ||
                    kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) {
                    if (auto s = weak.lock(); s && s->window)
                        s->error(L"WebView2 остановлен. Проверьте Runtime и заново откройте редактор.");
                }
                return S_OK;
            }).Get(), &token);
        web->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
            [weak](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                BOOL ok = FALSE;
                args->get_IsSuccess(&ok);
                if (auto s = weak.lock(); s && s->window && !ok)
                    s->error(L"WebView2 не загрузил интерфейс. Заново откройте редактор.");
                return S_OK;
            }).Get(), &token);
        auto guard = Callback<ICoreWebView2NavigationStartingEventHandler>(
            [origin](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                LPWSTR uri = nullptr;
                if (FAILED(args->get_Uri(&uri)) || !uri || wcsncmp(uri, origin.c_str(), origin.size()))
                    args->put_Cancel(TRUE);
                CoTaskMemFree(uri);
                return S_OK;
            });
        auto popup = Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                return args->put_Handled(TRUE);
            });
        if (FAILED(web->add_NavigationStarting(guard.Get(), &token)) ||
            FAILED(web->add_NewWindowRequested(popup.Get(), &token)) ||
            FAILED(web->Navigate(address.c_str()))) {
            error(L"Не удалось открыть интерфейс webchordus.");
            return;
        }
        SetWindowTextW(window, L"Loading interface...");
        controller->put_IsVisible(TRUE);
    }

    ~Surface()
    {
        if (controller) controller->Close();
        if (window && IsWindow(window)) DestroyWindow(window);
    }
};

LRESULT CALLBACK surfaceProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR data)
{
    auto* surface = reinterpret_cast<Surface*>(data);
    if (msg == WM_TIMER && w == 1) {
        surface->navigate();
        return 0;
    }
    if (msg == WM_SIZE) surface->size();
    if (msg == WM_NCDESTROY) {
        RemoveWindowSubclass(hwnd, surfaceProc, id);
        surface->window = nullptr;
    }
    return DefSubclassProc(hwnd, msg, w, l);
}

void startBrowser(const std::shared_ptr<Surface>& surface)
{
    PWSTR local = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) {
        surface->error(L"Недоступен каталог LocalAppData.");
        return;
    }
    const auto folder = std::filesystem::path(local) / L"webchordus" / L"WebView2";
    CoTaskMemFree(local);
    std::weak_ptr<Surface> weak = surface;
    auto created = Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
        [weak](HRESULT hr, ICoreWebView2Controller* controller) -> HRESULT {
            auto s = weak.lock();
            if (!s || !s->window) {
                if (controller) controller->Close();
                return S_OK;
            }
            if (FAILED(hr) || !controller || FAILED(controller->get_CoreWebView2(&s->web))) {
                s->error(L"Ошибка контроллера WebView2.");
                return S_OK;
            }
            s->controller = controller;
            controller->put_IsVisible(FALSE);
            ComPtr<ICoreWebView2Settings> settings;
            if (SUCCEEDED(s->web->get_Settings(&settings))) {
                settings->put_AreDefaultContextMenusEnabled(FALSE);
                settings->put_IsZoomControlEnabled(FALSE);
                settings->put_AreDevToolsEnabled(FALSE);
                settings->put_IsStatusBarEnabled(FALSE);
                ComPtr<ICoreWebView2Settings5> touch;
                if (SUCCEEDED(settings.As(&touch))) touch->put_IsPinchZoomEnabled(FALSE);
            }
            s->size();
            SetTimer(s->window, 1, 100, nullptr);
            s->navigate();
            return S_OK;
        });
    auto ready = Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
        [weak, created](HRESULT hr, ICoreWebView2Environment* environment) -> HRESULT {
            auto s = weak.lock();
            if (!s || !s->window) return S_OK;
            if (FAILED(hr) || !environment ||
                FAILED(environment->CreateCoreWebView2Controller(s->window, created.Get())))
                s->error(L"Не удалось создать WebView2. Проверьте WebView2 Runtime.");
            return S_OK;
        });
    if (FAILED(CreateCoreWebView2EnvironmentWithOptions(nullptr, folder.c_str(), nullptr, ready.Get())))
        surface->error(L"Не удалось запустить WebView2 Runtime.");
}

class Editor final : public Steinberg::CPluginView {
    static inline const Steinberg::ViewRect initial{0, 0, 1130, 715};
    std::shared_ptr<EditorEndpoint> endpoint;
    std::shared_ptr<Surface> surface;
    bool com = false;

    void releaseView()
    {
        surface.reset();
        if (com) CoUninitialize();
        com = false;
    }

public:
    explicit Editor(std::shared_ptr<EditorEndpoint> e) : CPluginView(&initial), endpoint(std::move(e)) {}
    ~Editor() override { releaseView(); }

    Steinberg::tresult PLUGIN_API isPlatformTypeSupported(Steinberg::FIDString type) override
    {
        return type && !std::strcmp(type, Steinberg::kPlatformTypeHWND) ?
            Steinberg::kResultTrue : Steinberg::kResultFalse;
    }
    Steinberg::tresult PLUGIN_API attached(void* parent, Steinberg::FIDString type) override
    {
        if (!parent || isAttached() || isPlatformTypeSupported(type) != Steinberg::kResultTrue)
            return Steinberg::kInvalidArgument;
        auto result = CPluginView::attached(parent, type);
        if (result != Steinberg::kResultOk) return result;
        surface = std::make_shared<Surface>();
        surface->endpoint = endpoint;
        surface->window = CreateWindowExW(0, L"STATIC", L"Подключение к webchordus…",
            WS_VISIBLE | WS_CHILD | WS_CLIPCHILDREN | SS_LEFT, 0, 0, rect.getWidth(), rect.getHeight(),
            static_cast<HWND>(parent), nullptr, nullptr, nullptr);
        if (!surface->window || !SetWindowSubclass(surface->window, surfaceProc, 1, DWORD_PTR(surface.get()))) {
            removed();
            return Steinberg::kResultFalse;
        }
        com = SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED));
        if (com) startBrowser(surface);
        else surface->error(L"Для WebView2 нужен поток интерфейса COM STA.");
        return result;
    }

    Steinberg::tresult PLUGIN_API removed() override
    {
        releaseView();
        return CPluginView::removed();
    }

    Steinberg::tresult PLUGIN_API onSize(Steinberg::ViewRect* size) override
    {
        if (!size) return Steinberg::kInvalidArgument;
        if (surface && surface->window) MoveWindow(surface->window, 0, 0, size->getWidth(), size->getHeight(), TRUE);
        return CPluginView::onSize(size);
    }
    Steinberg::tresult PLUGIN_API canResize() override { return Steinberg::kResultTrue; }
    Steinberg::tresult PLUGIN_API checkSizeConstraint(Steinberg::ViewRect* size) override
    {
        if (!size) return Steinberg::kInvalidArgument;
        size->right = size->left + std::max<Steinberg::int32>(640, size->getWidth());
        size->bottom = size->top + std::max<Steinberg::int32>(420, size->getHeight());
        return Steinberg::kResultTrue;
    }
};
}
Steinberg::IPlugView* createEditor(std::shared_ptr<EditorEndpoint> endpoint)
{
    return new Editor(std::move(endpoint));
}
}
