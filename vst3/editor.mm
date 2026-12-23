#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

#include "editor.hpp"
#include "public.sdk/source/common/pluginview.h"

#include <algorithm>
#include <cstring>

@interface WebchordusNavigation : NSObject <WKNavigationDelegate>
@property(nonatomic, copy) NSString* host;
@property(nonatomic, copy) NSNumber* port;
@end

@implementation WebchordusNavigation
- (void)webView:(WKWebView*)view decidePolicyForNavigationAction:(WKNavigationAction*)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))handler
{
    NSURL* url = action.request.URL;
    const bool allowed = [url.scheme isEqualToString:@"http"] &&
        [url.host isEqualToString:self.host] && [url.port isEqual:self.port];
    handler(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView*)view didFailProvisionalNavigation:(WKNavigation*)navigation
    withError:(NSError*)error
{
    if (error.code == NSURLErrorCancelled) return;
    NSTextField* message = [NSTextField labelWithString:
        [@"Не удалось открыть интерфейс webchordus: " stringByAppendingString:error.localizedDescription]];
    message.frame = NSMakeRect(20, 20, MAX(400, view.bounds.size.width - 40), 30);
    [view addSubview:message];
}

@end

namespace webchordus {
namespace {
class Editor final : public Steinberg::CPluginView {
public:
    explicit Editor(std::shared_ptr<EditorEndpoint> state)
        : CPluginView(&initialSize), endpoint(std::move(state)) {}

    ~Editor() override { releaseView(); }

    Steinberg::tresult PLUGIN_API isPlatformTypeSupported(Steinberg::FIDString platform) override
    {
        return platform && std::strcmp(platform, Steinberg::kPlatformTypeNSView) == 0 ?
            Steinberg::kResultTrue : Steinberg::kResultFalse;
    }

    Steinberg::tresult PLUGIN_API attached(void* parent, Steinberg::FIDString platform) override
    {
        if (!parent || isAttached() || isPlatformTypeSupported(platform) != Steinberg::kResultTrue)
            return Steinberg::kInvalidArgument;
        const auto result = CPluginView::attached(parent, platform);
        if (result != Steinberg::kResultOk) return result;
        NSView* host = (__bridge NSView*)parent;
        WKWebViewConfiguration* config = [[WKWebViewConfiguration alloc] init];
        config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        navigation = [WebchordusNavigation new];
        view = [[WKWebView alloc] initWithFrame:host.bounds configuration:config];
        view.navigationDelegate = navigation;
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [host addSubview:view];
        hint = [NSTextField labelWithString:@"Подключение к webchordus…"];
        hint.frame = NSMakeRect(20, 20, 580, 30);
        [view addSubview:hint];
        timer = [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer* waiting) {
            if (load()) [waiting invalidate];
        }];
        if (load()) [timer invalidate];
        return result;
    }

    Steinberg::tresult PLUGIN_API removed() override
    {
        releaseView();
        return CPluginView::removed();
    }

    Steinberg::tresult PLUGIN_API canResize() override { return Steinberg::kResultTrue; }

    Steinberg::tresult PLUGIN_API checkSizeConstraint(Steinberg::ViewRect* size) override
    {
        if (!size) return Steinberg::kInvalidArgument;
        size->right = size->left + std::max<Steinberg::int32>(640, size->getWidth());
        size->bottom = size->top + std::max<Steinberg::int32>(420, size->getHeight());
        return Steinberg::kResultTrue;
    }

private:
    bool load()
    {
        std::string url;
        {
            std::lock_guard lock(endpoint->mutex);
            url = endpoint->url;
        }
        if (url.empty()) {
            if (++attempts >= 80) hint.stringValue = @"Связь с VST3 не установлена. Откройте редактор снова.";
            return attempts >= 80;
        }
        if (url == "!") {
            hint.stringValue = @"Не удалось запустить локальный сервер webchordus.";
            return true;
        }
        NSURL* address = [NSURL URLWithString:[NSString stringWithUTF8String:url.c_str()]];
        if (!address) return true;
        navigation.host = address.host;
        navigation.port = address.port;
        [hint removeFromSuperview];
        [view loadRequest:[NSURLRequest requestWithURL:address]];
        return true;
    }

    void releaseView()
    {
        [timer invalidate];
        timer = nil;
        view.navigationDelegate = nil;
        [view stopLoading];
        [view removeFromSuperview];
        view = nil;
        navigation = nil;
        hint = nil;
    }

    static inline const Steinberg::ViewRect initialSize{0, 0, 1130, 715};
    std::shared_ptr<EditorEndpoint> endpoint;
    WKWebView* view = nil;
    WebchordusNavigation* navigation = nil;
    NSTextField* hint = nil;
    NSTimer* timer = nil;
    int attempts = 0;
};
}

Steinberg::IPlugView* createEditor(std::shared_ptr<EditorEndpoint> endpoint)
{
    return new Editor(std::move(endpoint));
}
}
