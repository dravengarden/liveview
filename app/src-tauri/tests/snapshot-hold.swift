@main
struct SnapshotHoldTests {
  static func check(_ condition: Bool, _ what: String) {
    guard condition else { fatalError(what) }
  }

  static func main() {
    var hold = SnapshotHold()
    check(!hold.isHeld && !hold.release(), "a ready without a return changes nothing")

    // The page is live as soon as it says so; nothing else has to finish first.
    let first = hold.begin()
    check(hold.isHeld, "the snapshot is held until the page is ready")
    check(hold.release() && !hold.isHeld, "ready releases the touches at once")
    check(!hold.release(), "a second ready changes nothing")
    check(!hold.expire(first) && !hold.isHeld, "a late timeout changes nothing")

    // A page that never answers must not lock the reader.
    let silent = hold.begin()
    check(hold.expire(silent) && !hold.isHeld, "the timeout releases the touches")

    // Two returns in a row: what belongs to the earlier one is stale.
    let earlier = hold.begin()
    let later = hold.begin()
    check(!hold.expire(earlier) && hold.isHeld, "an earlier timeout spares the later return")
    check(hold.expire(later) && !hold.isHeld, "the later return has its own timeout")
    print("Snapshot hold tests passed")
  }
}
