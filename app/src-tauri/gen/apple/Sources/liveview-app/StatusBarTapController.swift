// StatusBarTapController: tells the page that a person tapped the status bar.
//
// iOS keeps that tap for itself. It looks for a scroll view with `scrollsToTop`
// that is not at its top yet, and scrolls it. The reader scrolls elements inside of
// the page: WebKit turns `scrollsToTop` off for their scroll views, and the web
// view's own one, the only candidate, never leaves its top. So nothing happened.
//
// Here a scroll view behind the page takes the web view's place. It is always one
// point away from its top, so iOS always asks its delegate, which answers no and
// passes the tap on as the window event `lv-status-bar-tap`. The page knows what is
// showing (web/src/reader/status-bar-scroll.ts). A page that does not listen ignores it.

import UIKit
import WebKit

@objc(StatusBarTapController) public final class StatusBarTapController: NSObject,
  UIScrollViewDelegate {
  private static var controllers: [ObjectIdentifier: StatusBarTapController] = [:]

  private weak var webView: WKWebView?
  private let target = StatusBarTapTarget()

  @objc public static func installOnWebView(_ webView: WKWebView) {
    let key = ObjectIdentifier(webView)
    if controllers[key] != nil { return }
    controllers[key] = StatusBarTapController(webView: webView)
  }

  private init(webView: WKWebView) {
    self.webView = webView
    super.init()
    // iOS may ask nobody when several scroll views want the tap.
    webView.scrollView.scrollsToTop = false
    target.delegate = self
    target.frame = webView.bounds
    target.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // Behind the page, which covers it: no touch ever reaches it.
    webView.insertSubview(target, at: 0)
  }

  public func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    webView?.evaluateJavaScript(
      "window.dispatchEvent(new Event('lv-status-bar-tap'))", completionHandler: nil)
    return false
  }
}

/// Empty, and never at its top.
private final class StatusBarTapTarget: UIScrollView {
  override init(frame: CGRect) {
    super.init(frame: frame)
    scrollsToTop = true
    backgroundColor = .clear
    contentInsetAdjustmentBehavior = .never
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    accessibilityElementsHidden = true
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = CGSize(width: bounds.width, height: bounds.height + 1)
    if contentSize != size { contentSize = size }
    if contentOffset.y != 1 { contentOffset = CGPoint(x: 0, y: 1) }
  }
}
