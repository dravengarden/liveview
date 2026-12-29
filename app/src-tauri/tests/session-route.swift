import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

@main
struct SessionRouteTests {
  static func check(_ condition: Bool, _ what: String) {
    guard condition else { fatalError(what) }
  }

  static func main() {
    let servers: Set<String> = ["https://reader.example", "http://127.0.0.1:4160"]
    let token = String(repeating: "t", count: 43)
    func carries(_ address: String) -> Bool {
      SessionRoute.mayCarry(URL(string: address)!, servers: servers)
    }

    check(carries("https://reader.example/api/blob/00"), "the server gets the token")
    check(carries("https://READER.example:443/api/raw?path=a"), "origins compare as origins")
    check(carries("http://127.0.0.1:4160/api/books"), "loopback is inside the device")
    for address in [
      "http://reader.example/api/books",
      "https://reader.example:8443/api/books",
      "https://reader.example.evil.example/api/books",
      "https://reader.example@evil.example/api/books",
      "https://other.example/api/books",
      "http://127.0.0.1:4161/api/books",
      "lvsync://localhost/origins",
      "file:///etc/hosts",
    ] {
      check(!carries(address), "no token for \(address)")
    }
    check(
      !SessionRoute.mayCarry(
        URL(string: "http://192.0.2.7:4160/api/books")!, servers: ["http://192.0.2.7:4160"]
      ),
      "a named server without TLS gets no token"
    )

    let url = URL(string: "https://reader.example/api/audio?path=a")!
    let request = SessionRoute.request(url, token: token)
    check(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)", "header")
    check(request.url == url, "the token never enters the URL")
    check(
      SessionRoute.request(url, token: nil).value(forHTTPHeaderField: "Authorization") == nil,
      "signed out, requests are as before"
    )

    let cookie = SessionRoute.cookie(url, token: token)
    check(cookie?.name == "__Host-liveview_session" && cookie?.value == token, "cookie")
    check(cookie?.isSecure == true && cookie?.path == "/", "the cookie needs TLS")
    let local = SessionRoute.cookie(URL(string: "http://127.0.0.1:4160/a")!, token: token)
    check(local?.isSecure == false, "loopback has none")

    check(
      SessionRoute.isSignIn(URL(string: "https://reader.example/auth/start?state=a")!), "sign-in"
    )
    check(!SessionRoute.isSignIn(URL(string: "https://reader.example/api/raw")!), "other pages")
    check(!SessionRoute.isSignIn(URL(string: "http://reader.example/auth/start")!), "without TLS")
    check(SessionRoute.isToken(token), "a token")
    check(!SessionRoute.isToken("short") && !SessionRoute.isToken(token + ";"), "not a token")

    // Script messages: the reader's own page, not what a chapter embeds.
    check(SessionRoute.isReader(mainFrame: true, scheme: "lvsync", host: "localhost"), "reader")
    check(!SessionRoute.isReader(mainFrame: false, scheme: "lvsync", host: "localhost"), "frame")
    check(!SessionRoute.isReader(mainFrame: true, scheme: "lvsync", host: "evil"), "other host")
    check(!SessionRoute.isReader(mainFrame: true, scheme: "https", host: "localhost"), "website")
    check(!SessionRoute.isReader(mainFrame: false, scheme: "", host: ""), "opaque origin")

    // The widget: an address in the shared defaults is not a server the app accepted.
    let entry = SessionEntry(token: token, servers: ["https://reader.example"])
    check(entry.token(for: url) == token, "the widget asks the app's server")
    check(entry.token(for: URL(string: "https://evil.example/api/books")!) == nil, "named only")
    check(SessionEntry(token: token, servers: []).token(for: url) == nil, "no server, no token")
    check(entry.data.flatMap(SessionEntry.init(data:)) == entry, "the entry survives the Keychain")
    check(SessionEntry(data: Data(token.utf8)) == nil, "a token without its servers")
    check(
      SessionEntry(token: "short", servers: []).data.flatMap(SessionEntry.init(data:)) == nil,
      "an entry without a token"
    )

    // Redirects.
    func redirect(_ to: String) -> URLRequest? {
      let answer = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!
      var followed: URLRequest?
      SameOriginRedirects.shared.urlSession(
        URLSession.shared, task: URLSession.shared.dataTask(with: url),
        willPerformHTTPRedirection: answer, newRequest: URLRequest(url: URL(string: to)!)
      ) { followed = $0 }
      return followed
    }
    check(redirect("https://reader.example/api/other") != nil, "the same server")
    for address in [
      "https://evil.example/api/audio", "http://reader.example/api/audio",
      "https://reader.example:8443/api/audio", "https://a@reader.example/api/audio",
    ] {
      check(redirect(address) == nil, "no redirect to \(address)")
    }
    print("session route: ok")
  }
}
