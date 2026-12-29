// Sign-in for the native app (specs/architecture/sign-in.md).
//
// The page (web/src/session.ts) runs the sign-in. This controller does what a page
// cannot: open the system's browser session, keep the token in the Keychain, and give
// the token to the requests that native code makes by itself.
//
// Protocol (web → native, WKScriptMessage "lvNativeSession"): {kind, data: {id, ...}},
// each answered through window.__lvHostResolve(id, json):
//   read   {origin}         → {token?}           `origin` is the page's server
//   store  {origin, token}  → {ok}
//   clear  {}               → {ok}
//   signIn {url}            → {callback} | {cancelled: true} | {error}
//
// The page never puts a token in a URL, and neither does this file.

import AuthenticationServices
import AVFoundation
import UIKit
import WebKit

/// The token for native requests. Any thread.
enum NativeSession {
  private static let lock = NSLock()
  private static var token: String?
  private static var servers: Set<String> = []

  static func serve(origin: String) {
    guard let url = URL(string: origin), let origin = SessionRoute.origin(url) else { return }
    lock.lock()
    // Tracks queued before a change of route keep their old address.
    servers.insert(origin)
    lock.unlock()
  }

  static func set(_ next: String?) {
    lock.lock()
    token = next
    lock.unlock()
  }

  private static func credential(_ url: URL) -> String? {
    lock.lock()
    defer { lock.unlock() }
    return SessionRoute.mayCarry(url, servers: servers) ? token : nil
  }

  static func request(_ url: URL) -> URLRequest {
    SessionRoute.request(url, token: credential(url))
  }

  static func playerItem(_ url: URL) -> AVPlayerItem {
    guard let token = credential(url), let cookie = SessionRoute.cookie(url, token: token) else {
      return AVPlayerItem(url: url)
    }
    return AVPlayerItem(asset: AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]]))
  }
}

@objc(NativeSessionController) public final class NativeSessionController: NSObject,
  WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
  private static var controllers: [ObjectIdentifier: NativeSessionController] = [:]
  private static let messageName = "lvNativeSession"

  private weak var webView: WKWebView?
  private var signIn: ASWebAuthenticationSession?

  @objc public static func installOnWebView(_ webView: WKWebView) {
    let key = ObjectIdentifier(webView)
    if controllers[key] != nil { return }
    let controller = NativeSessionController(webView: webView)
    controllers[key] = controller
    webView.configuration.userContentController.add(controller, name: messageName)
  }

  private init(webView: WKWebView) {
    self.webView = webView
    super.init()
    // Playback restored before the page is up still needs it.
    if case .token(let token) = SessionKeychain.read() { NativeSession.set(token) }
  }

  public func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    // The handler is visible to every frame, and a chapter can embed a page.
    guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "lvsync",
          let body = m.body as? [String: Any], let kind = body["kind"] as? String,
          let data = body["data"] as? [String: Any], let id = data["id"] as? String
    else { return }
    if let origin = data["origin"] as? String { NativeSession.serve(origin: origin) }
    switch kind {
    case "read":
      switch SessionKeychain.read() {
      case .token(let token):
        NativeSession.set(token)
        reply(id, ["token": token])
      case .none:
        NativeSession.set(nil)
        reply(id, [:])
      case .unavailable:
        reply(id, ["error": "keychain"])
      }
    case "store":
      guard let token = data["token"] as? String, SessionRoute.isToken(token),
            SessionKeychain.store(token) else { return reply(id, ["ok": false]) }
      NativeSession.set(token)
      reply(id, ["ok": true])
    case "clear":
      SessionKeychain.clear()
      NativeSession.set(nil)
      reply(id, ["ok": true])
    case "signIn":
      begin(id, data["url"] as? String)
    default:
      reply(id, ["error": "unknown"])
    }
  }

  private func begin(_ id: String, _ address: String?) {
    guard let address, let url = URL(string: address), SessionRoute.isSignIn(url) else {
      return reply(id, ["error": "address"])
    }
    signIn?.cancel()
    let session = ASWebAuthenticationSession(
      url: url, callbackURLScheme: SessionRoute.callbackScheme
    ) { [weak self] callback, error in
      DispatchQueue.main.async {
        guard let self else { return }
        self.signIn = nil
        if let callback {
          self.reply(id, ["callback": callback.absoluteString])
        } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
          self.reply(id, ["cancelled": true])
        } else {
          self.reply(id, ["error": "browser"])
        }
      }
    }
    session.presentationContextProvider = self
    // Share Safari's cookies: someone signed in at the issuer need not do it again.
    session.prefersEphemeralWebBrowserSession = false
    signIn = session
    if !session.start() {
      signIn = nil
      reply(id, ["error": "browser"])
    }
  }

  public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    webView?.window ?? ASPresentationAnchor()
  }

  private func reply(_ id: String, _ answer: [String: Any]) {
    // As one array, so that JSON does the quoting of both arguments.
    guard let json = try? JSONSerialization.data(withJSONObject: answer),
          let text = String(data: json, encoding: .utf8),
          let bytes = try? JSONSerialization.data(withJSONObject: [id, text]),
          let arguments = String(data: bytes, encoding: .utf8) else { return }
    webView?.evaluateJavaScript(
      "window.__lvHostResolve&&window.__lvHostResolve(...\(arguments))", completionHandler: nil
    )
  }
}
