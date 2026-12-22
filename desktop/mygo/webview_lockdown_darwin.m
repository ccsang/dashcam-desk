//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <Network/Network.h>
#import <WebKit/WebKit.h>
#include <dlfcn.h>
#include <stdio.h>
#include "webview_lockdown_darwin.h"

typedef nw_proxy_config_t (*evidence_nw_proxy_connect_fn)(nw_endpoint_t proxy_endpoint, nw_proxy_config_t fallback);

static WKWebView *evidence_find_webview(NSView *view) {
    if (!view) return nil;
    if ([view isKindOfClass:[WKWebView class]]) {
        return (WKWebView *)view;
    }
    for (NSView *subview in view.subviews) {
        WKWebView *found = evidence_find_webview(subview);
        if (found) return found;
    }
    return nil;
}

int evidence_lock_webview_loopback(uintptr_t windowHandle, int guardPort) {
    if (windowHandle == 0 || guardPort <= 0 || guardPort > 65535) {
        return -1;
    }
    NSWindow *window = (__bridge NSWindow *)(void *)windowHandle;
    if (!window || !window.contentView) {
        return -2;
    }
    WKWebView *webView = evidence_find_webview(window.contentView);
    if (!webView) {
        return -3;
    }
    WKWebsiteDataStore *store = webView.configuration.websiteDataStore;
    if (!store) {
        return -4;
    }
    SEL setProxySel = NSSelectorFromString(@"setProxyConfigurations:");
    if (![store respondsToSelector:setProxySel]) {
        return 1;
    }
    evidence_nw_proxy_connect_fn createConnect =
        (evidence_nw_proxy_connect_fn)dlsym(RTLD_DEFAULT, "nw_proxy_config_create_http_connect");
    if (!createConnect) {
        return 1;
    }
    char portBuf[16];
    snprintf(portBuf, sizeof(portBuf), "%d", guardPort);
    nw_endpoint_t endpoint = nw_endpoint_create_host("127.0.0.1", portBuf);
    if (!endpoint) {
        return -5;
    }
    nw_proxy_config_t proxy = createConnect(endpoint, nil);
    if (!proxy) {
        return -6;
    }
    NSArray *configs = @[ proxy ];
    void (*setProxy)(id, SEL, NSArray *) = (void (*)(id, SEL, NSArray *))[store methodForSelector:setProxySel];
    setProxy(store, setProxySel, configs);
    return 0;
}
