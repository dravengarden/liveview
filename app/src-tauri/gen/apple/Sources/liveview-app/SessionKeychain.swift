// The Keychain entry of the app's session (`SessionEntry`). It names no access group:
// it goes to the first one that the build is entitled to, which app and widget share
// when the build is signed with `keychain-access-groups`. Without that entitlement
// the app works the same, and the widget shows what it stored last.

import Foundation
import Security

enum SessionKeychain {
  enum Answer {
    case entry(SessionEntry)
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
      guard let data = found as? Data, let kept = SessionEntry(data: data) else { return .none }
      return .entry(kept)
    case errSecItemNotFound: return .none
    default: return .unavailable
    }
  }

  /// This device only, and readable while it is locked: playback goes on then.
  static func store(_ kept: SessionEntry) -> Bool {
    guard let data = kept.data else { return false }
    let value: [CFString: Any] = [
      kSecValueData: data,
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    // In place, so that a failure leaves the session that was there.
    let updated = SecItemUpdate(entry as CFDictionary, value as CFDictionary)
    guard updated == errSecItemNotFound else { return updated == errSecSuccess }
    let item = entry.merging(value) { _, new in new }
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  static func clear() {
    SecItemDelete(entry as CFDictionary)
  }
}
