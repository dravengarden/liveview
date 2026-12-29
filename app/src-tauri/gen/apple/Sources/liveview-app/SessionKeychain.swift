// The Keychain entry of the app's session token. The entry names no access group:
// it goes to the first one that the build is entitled to, which app and widget share
// when the build is signed with `keychain-access-groups`. Without that entitlement
// the app works the same, and the widget shows what it stored last.

import Foundation
import Security

enum SessionKeychain {
  enum Answer {
    case token(String)
    case none
    /// Not now: the device was not unlocked since it started.
    case unavailable
  }

  private static var entry: [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "liveview.session",
      kSecAttrAccount: "app",
    ]
  }

  static func read() -> Answer {
    var query = entry
    query[kSecReturnData] = true
    query[kSecMatchLimit] = kSecMatchLimitOne
    var found: CFTypeRef?
    switch SecItemCopyMatching(query as CFDictionary, &found) {
    case errSecSuccess:
      guard let data = found as? Data, let token = String(data: data, encoding: .utf8),
            SessionRoute.isToken(token) else { return .none }
      return .token(token)
    case errSecItemNotFound: return .none
    default: return .unavailable
    }
  }

  /// This device only, and readable while it is locked: playback goes on then.
  static func store(_ token: String) -> Bool {
    clear()
    var item = entry
    item[kSecValueData] = Data(token.utf8)
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  static func clear() {
    SecItemDelete(entry as CFDictionary)
  }
}
