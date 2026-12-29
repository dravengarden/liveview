// Where the app's session token may go (specs/architecture/sign-in.md). Foundation
// only, and also part of the widget; tests/session-route.swift runs it anywhere.

import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum SessionRoute {
  /// The server's cookie. AVPlayer sends cookies, but offers no way to add a header.
  static let cookieName = "__Host-liveview_session"
  static let callbackScheme = "liveview-signin"

  /// Encrypted, or inside this device.
  static func isPrivate(_ url: URL) -> Bool {
    guard let host = url.host, !host.isEmpty, url.user == nil else { return false }
    switch url.scheme?.lowercased() {
    case "https": return true
    case "http": return ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host)
    default: return false
    }
  }

  /// `scheme://host[:port]`, without a default port.
  static func origin(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else {
      return nil
    }
    let standard = scheme == "https" ? 443 : 80
    guard let port = url.port, port != standard else { return "\(scheme)://\(host)" }
    return "\(scheme)://\(host):\(port)"
  }

  /// Whether a request to `url` may carry the token: the page named its server.
  static func mayCarry(_ url: URL, servers: Set<String>) -> Bool {
    guard isPrivate(url), let origin = origin(url) else { return false }
    return servers.contains(origin)
  }

  /// Whether a script message comes from the reader itself. Message handlers are
  /// visible to every frame, and a chapter can embed a page of its own.
  static func isReader(mainFrame: Bool, scheme: String, host: String) -> Bool {
    mainFrame && scheme.lowercased() == "lvsync" && host.lowercased() == "localhost"
  }

  /// Our server redirects no request that native code makes, and one to another
  /// origin could take the token along.
  static func mayFollow(from: URL?, to: URL?) -> Bool {
    guard let from, let to, let origin = origin(from) else { return false }
    return isPrivate(to) == isPrivate(from) && self.origin(to) == origin
  }

  /// The one page that the system's browser session may be opened with.
  static func isSignIn(_ url: URL) -> Bool {
    isPrivate(url) && url.path == "/auth/start"
  }

  static func isToken(_ value: String) -> Bool {
    (32...128).contains(value.utf8.count) && value.utf8.allSatisfy { byte in
      (0x30...0x39).contains(byte) || (0x41...0x5A).contains(byte)
        || (0x61...0x7A).contains(byte) || byte == 0x2D || byte == 0x5F
    }
  }

  static func request(_ url: URL, token: String?) -> URLRequest {
    var request = URLRequest(url: url)
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return request
  }

  static func cookie(_ url: URL, token: String) -> HTTPCookie? {
    guard let host = url.host else { return nil }
    var properties: [HTTPCookiePropertyKey: Any] = [
      .name: cookieName, .value: token, .domain: host, .path: "/",
    ]
    // On loopback without TLS a Secure cookie would stay behind.
    if url.scheme?.lowercased() == "https" { properties[.secure] = "TRUE" }
    return HTTPCookie(properties: properties)
  }
}

/// The token and the servers it is for, as the Keychain keeps them. Only the app writes
/// the entry. The widget asks it, because the address the widget loads comes from
/// defaults, which are no authority on where the token may go.
struct SessionEntry: Codable, Equatable {
  let token: String
  /// Origins that the reader's page named as its server.
  let servers: Set<String>

  func token(for url: URL) -> String? {
    SessionRoute.mayCarry(url, servers: servers) ? token : nil
  }

  var data: Data? { try? JSONEncoder().encode(self) }

  init(token: String, servers: Set<String>) {
    self.token = token
    self.servers = servers
  }

  init?(data: Data) {
    guard let entry = try? JSONDecoder().decode(SessionEntry.self, from: data),
          SessionRoute.isToken(entry.token) else { return nil }
    self = entry
  }
}

/// The delegate of every URLSession whose requests carry the token.
final class SameOriginRedirects: NSObject, URLSessionTaskDelegate {
  static let shared = SameOriginRedirects()

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // Refused, the redirect itself is the answer: nothing that a caller takes.
    let follow = SessionRoute.mayFollow(from: response.url, to: request.url)
    completionHandler(follow ? request : nil)
  }
}
