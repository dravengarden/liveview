// Native-layer tweaks for the liveview WKWebView shell. These are the whole
// point of wrapping the web UI in Tauri: things a pure-web PWA on iOS cannot do.
//
// Compiled into the app (xcodegen includes everything under Sources/); the
// C constructors run once at image load, before any WebView exists.
//
// NOTE: this file lives in the generated gen/apple tree but is hand-authored and
// committed. If you ever re-run `cargo tauri ios init`, confirm it survived
// (init leaves extra Sources/*.mm alone — see src-tauri/README.md gotchas).
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <MediaPlayer/MediaPlayer.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#import <objc/message.h>

// (1) THE reason this shell exists: background / lock-screen audiobook playback.
//
// A WKWebView shares the app's AVAudioSession. By default that session is in a
// category that the OS silences the moment the app backgrounds, so a pure-web
// PWA's <audio> stops when the screen locks. Putting the session in the
// Playback category — paired with the `audio` UIBackgroundMode in
// Info.ios.plist — tells iOS this app plays primary audio that should continue
// in the background, and lets the MediaSession API the web app already drives
// surface on the lock screen / Control Center.
//
// SpokenAudio mode is the audiobook-appropriate variant (it interacts correctly
// with other spoken-audio apps / CarPlay). We set the category but DON'T force
// the session active here — the web layer activates it when playback actually
// starts (avoids ducking other apps while liveview is only being read).
__attribute__((constructor)) static void liveviewConfigureAudioSession(void) {
    @autoreleasepool {
        AVAudioSession *session = [AVAudioSession sharedInstance];
        NSError *err = nil;
        [session setCategory:AVAudioSessionCategoryPlayback
                        mode:AVAudioSessionModeSpokenAudio
                     options:0
                       error:&err];
        if (err) {
            NSLog(@"[liveview] AVAudioSession setCategory failed: %@", err);
        }
    }
}

// (2) Remove the iOS keyboard accessory bar (the ∧ ∨ + Done strip above the
// keyboard) — it can't be removed from a pure-web PWA, only by a native
// WKWebView owner making the private WKContentView return a nil
// inputAccessoryView. liveview's only text input is the shelf search box, so the
// bar is pure noise there.
__attribute__((constructor)) static void liveviewStripKeyboardAccessoryBar(void) {
    @autoreleasepool {
        Class cls = NSClassFromString(@"WKContentView");
        if (!cls) {
            return;
        }
        SEL sel = @selector(inputAccessoryView);
        IMP nilImp = imp_implementationWithBlock(^id(id _self) { return nil; });

        Method existing = class_getInstanceMethod(cls, sel);
        const char *types = existing ? method_getTypeEncoding(existing) : "@@:";

        // class_addMethod adds an override ONLY on WKContentView when the method
        // is inherited; it returns NO when WKContentView already defines its own,
        // in which case we replace that own implementation. Either way we never
        // touch a shared superclass implementation.
        if (!class_addMethod(cls, sel, nilImp, types)) {
            method_setImplementation(class_getInstanceMethod(cls, sel), nilImp);
        }
    }
}

// (3) Edge-swipe back/forward. WKWebView ships with
// `allowsBackForwardNavigationGestures` OFF, but Safari / a standalone PWA have
// it ON — which is why swiping from the screen edge to go "back" worked as a web
// app but stopped in the native shell. liveview routes entirely via the History
// API (pushState/popstate), so re-enabling the gesture navigates that SAME
// history — purely native, zero web change, the PWA is untouched. Swizzle
// WKWebView's designated initializer so EVERY instance (Tauri's webview
// included) gets it on; the constructor runs at image load, before any webview
// is created.
static id (*lv_orig_wk_init)(id, SEL, CGRect, id) = NULL;

@interface LiveviewSelectionHapticHandler : NSObject <WKScriptMessageHandler>
@end

@implementation LiveviewSelectionHapticHandler {
    UISelectionFeedbackGenerator *_selectionGenerator;
}
- (instancetype)init {
    if ((self = [super init])) {
        // Keep one generator alive for the WebView lifetime. Preparing this at
        // touch-down gives the Taptic Engine time to wake before the drawer
        // reaches its magnetic commit threshold.
        _selectionGenerator = [[UISelectionFeedbackGenerator alloc] init];
    }
    return self;
}
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    // As `isFromReader` in NativeSessionController.swift: not from an embedded page.
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    if (!message.frameInfo.mainFrame || ![origin.protocol isEqualToString:@"lvsync"] ||
        ![origin.host isEqualToString:@"localhost"]) {
        return;
    }
    if ([message.body isEqual:@"prepare-selection"]) {
        [_selectionGenerator prepare];
        return;
    }
    if ([message.body isEqual:@"selection"]) {
        [_selectionGenerator selectionChanged];
        // Keep reversals across the same magnetic threshold responsive.
        [_selectionGenerator prepare];
    }
}
@end

static id lv_wk_init(id self, SEL _cmd, CGRect frame, id configuration) {
    WKWebViewConfiguration *webConfiguration = (WKWebViewConfiguration *)configuration;
    WKUserContentController *contentController = webConfiguration.userContentController;
    LiveviewSelectionHapticHandler *hapticHandler =
        [[LiveviewSelectionHapticHandler alloc] init];
    [contentController addScriptMessageHandler:hapticHandler
                                          name:@"liveviewSelectionHaptic"];
    NSString *hapticBridge =
        @"window.__nativePrepareSelectionHaptic=function(){try{"
         "window.webkit.messageHandlers.liveviewSelectionHaptic.postMessage("
         "'prepare-selection')}catch(e){}};"
         "window.__nativeSelectionHaptic=function(){try{"
         "window.webkit.messageHandlers.liveviewSelectionHaptic.postMessage("
         "'selection')}catch(e){}};";
    [contentController addUserScript:[[WKUserScript alloc]
        initWithSource:hapticBridge
         injectionTime:WKUserScriptInjectionTimeAtDocumentStart
      forMainFrameOnly:YES]];
    id wv = lv_orig_wk_init(self, _cmd, frame, configuration);
    if (wv) {
        // DEBUG ONLY: make the webview show up in Safari's Web Inspector AND to
        // ios_webkit_debug_proxy (iOS 16.4+ requires this opt-in; without it the
        // WebView is invisible to all remote debuggers). This is what lets an agent
        // attach devtools to the running app — read the DOM, computed styles,
        // console, and eval JS — headlessly via ios_webkit_debug_proxy. Gated to
        // DEBUG so release/device builds never expose the inspector.
#if DEBUG
        if (@available(iOS 16.4, macOS 13.3, *)) {
            ((WKWebView *)wv).inspectable = YES;
        }
        // Headless eval bridge (LvDevBridge.swift): a loopback HTTP server that runs
        // evaluateJavaScript on this webview, so an agent can read the DOM / eval JS
        // over SSH without a GUI. iOS-simulator devtools the usbmux-based
        // ios_webkit_debug_proxy can't provide. DEBUG-only; same header-free dynamic
        // install as the controllers below.
        SEL devInstallSel = NSSelectorFromString(@"installOnWebView:");
        Class devCls = NSClassFromString(@"LvDevBridge");
        if (devCls && [devCls respondsToSelector:devInstallSel]) {
            ((void (*)(id, SEL, id))objc_msgSend)(devCls, devInstallSel, wv);
        }
#endif
        // WKWebView's built-in back-forward gesture is now OFF: the native-nav
        // bridge below OWNS the back transition (it snapshots + slides + holds
        // until the web is painted, which the built-in gesture does NOT — that
        // gesture drops its snapshot the instant the hash history "navigates",
        // before the SPA re-renders, so the ~480ms return-freeze still showed
        // through). Leaving both on would double-animate the swipe. Web-side the
        // left-edge swipe handler still drives backToLanding → native pop.
        ((WKWebView *)wv).allowsBackForwardNavigationGestures = NO;
        // Install the native snapshot-transition navigation bridge
        // (SnapshotNavController.swift). Looked up dynamically so this
        // file needs no compile-time dependency on the generated -Swift.h header:
        // it's a Swift @objc(SnapshotNavController) class whose +installOnWebView:
        // registers the "lvNativeNav" WKScriptMessageHandler. The web half no-ops
        // off-shell, so this is the ONLY place the native transition is wired in.
        SEL installSel = NSSelectorFromString(@"installOnWebView:");
        Class navCls = NSClassFromString(@"SnapshotNavController");
        if (navCls && [navCls respondsToSelector:installSel]) {
            ((void (*)(id, SEL, id))objc_msgSend)(navCls, installSel, wv);
        }
        // Taps on the status bar (StatusBarTapController.swift).
        Class statusBarCls = NSClassFromString(@"StatusBarTapController");
        if (statusBarCls && [statusBarCls respondsToSelector:installSel]) {
            ((void (*)(id, SEL, id))objc_msgSend)(statusBarCls, installSel, wv);
        }
        // Sign-in and the session of native requests (NativeSessionController.swift).
        // Before the audio engine, which can load a track at once.
        Class sessionCls = NSClassFromString(@"NativeSessionController");
        if (sessionCls && [sessionCls respondsToSelector:installSel]) {
            ((void (*)(id, SEL, id))objc_msgSend)(sessionCls, installSel, wv);
        }
        // Native AUDIO engine (LiveView media bridge → NativeAudioController):
        // decodes the audiobook in a native AVPlayer + owns the AVAudioSession +
        // MPRemoteCommandCenter + MPNowPlayingInfoCenter, with the web as a thin
        // remote. The web <audio> CANNOT hold the session / resume after a long
        // background-locked pause (WebKit limitation, bugs.webkit.org #198277), so
        // moving decoding native is the only reliable lock-screen/background fix.
        // SUPERSEDES the older NativeMediaController web-<audio> bridge — installing
        // both would double-wire MPRemoteCommandCenter, so only this one is wired.
        // Same dynamic, header-free install as the nav controller above.
        Class audioCls = NSClassFromString(@"NativeAudioController");
        if (audioCls && [audioCls respondsToSelector:installSel]) {
            ((void (*)(id, SEL, id))objc_msgSend)(audioCls, installSel, wv);
        }
        // (Reader-CONTENT offline layer RETIRED: it moved off the Swift
        // LvSyncController "lvSync" WKScriptMessageHandler to the cross-platform
        // Rust tauri-plugin-lvsync served over the `lvsync://` scheme — now that the
        // app loads a LOCAL bundled origin, the custom scheme reaches Rust directly.
        // Audio stays native, AVPlayer, above.)
    }
    return wv;
}

__attribute__((constructor)) static void liveviewEnableSwipeBack(void) {
    @autoreleasepool {
        Method m = class_getInstanceMethod(
            [WKWebView class], @selector(initWithFrame:configuration:));
        if (m) {
            lv_orig_wk_init =
                (id (*)(id, SEL, CGRect, id))method_getImplementation(m);
            method_setImplementation(m, (IMP)lv_wk_init);
        }
    }
}

// (4) Lock-screen skip interval = 15s (iOS-only, native shell only). The system
// draws the lock-screen / Control Center skip buttons from the shared
// MPRemoteCommandCenter; the number is each skip command's `preferredIntervals`.
// WebKit drives these for WKWebView media but leaves the interval at the system
// default (10s) — a pure web app / PWA can't touch it. The native host CAN:
// proactively SET preferredIntervals to [15] on the shared command center, and
// re-assert on a light timer (WebKit reconfigures the command center on each
// play/pause/load, which can reset it). The button then reads 15 and a tap fires
// a 15s skip (honoured by liveview's MediaSession seekOffset handler). The PWA is
// untouched — native-only. MediaPlayer.framework is linked (project.yml).
static void lv_applySkip15(void) {
    MPRemoteCommandCenter *cc = [MPRemoteCommandCenter sharedCommandCenter];
    cc.skipForwardCommand.preferredIntervals = @[ @15 ];
    cc.skipBackwardCommand.preferredIntervals = @[ @15 ];
}

__attribute__((constructor)) static void liveviewForceSkip15(void) {
    // Defer to the main run loop (the constructor runs before it exists), then
    // pin the interval and keep re-asserting it.
    dispatch_async(dispatch_get_main_queue(), ^{
        lv_applySkip15();
        [NSTimer scheduledTimerWithTimeInterval:1.5
                                        repeats:YES
                                          block:^(NSTimer *_Nonnull timer) {
                                            (void)timer;
                                            lv_applySkip15();
                                          }];
    });
}
