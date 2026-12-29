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
    print("session route: ok")
  }
}
