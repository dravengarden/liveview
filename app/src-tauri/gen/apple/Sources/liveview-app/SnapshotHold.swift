/// Whether a return to the shelf still holds its snapshot over the web view.
///
/// The controller intercepts touches exactly while `isHeld` is true. Until the page
/// says that the shelf has painted, a touch could reach a page that differs from the
/// snapshot (the shelf may have been sorted anew by the book just read). After that
/// the page is live, and an animation that is still running must not delay a touch.
struct SnapshotHold {
  private(set) var isHeld = false
  private var generation = 0

  /// Starts a hold, replacing one that is still waiting. Returns its number.
  mutating func begin() -> Int {
    generation &+= 1
    isHeld = true
    return generation
  }

  /// The page is ready. Returns false when nothing was held.
  mutating func release() -> Bool {
    guard isHeld else { return false }
    isHeld = false
    return true
  }

  /// Hold number `number` waited too long. A later one is left alone.
  mutating func expire(_ number: Int) -> Bool {
    guard number == generation else { return false }
    return release()
  }
}
