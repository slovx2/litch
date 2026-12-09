import CoreGraphics
import LitchComputerUseCore
import XCTest
@testable import LitchComputerUse

final class NativeWindowTests: XCTestCase {
  func testMatchesFloatingPanelAmongOverlappingAppWindows() {
    let panel = CGRect(x: 50, y: 60, width: 300, height: 180)
    let main = CGRect(x: 40, y: 50, width: 600, height: 400)
    let rows = [
      row(id: 1, owner: 8, layer: 0, frame: panel),
      row(id: 2, owner: 9, layer: 0, frame: main),
      row(id: 3, owner: 9, layer: 3, frame: panel),
      row(id: 4, owner: 9, layer: -1, frame: panel),
    ]
    let candidates = NativeWindow.candidates(rows, pid: 9)
    XCTAssertEqual(NativeWindow.match(candidates, axFrame: Rect(panel))?.id, 3)
    XCTAssertEqual(NativeWindow.match(candidates, axFrame: Rect(main))?.id, 2)
  }

  func testDoesNotChooseByLayerOrOrderWhenGeometryIsAmbiguous() {
    let panel = CGRect(x: 50, y: 60, width: 300, height: 180)
    let rows = [
      row(id: 1, owner: 9, layer: 3, frame: panel),
      row(id: 2, owner: 9, layer: 0, frame: panel.offsetBy(dx: 1, dy: 0)),
    ]
    let candidates = NativeWindow.candidates(rows, pid: 9)
    XCTAssertNil(NativeWindow.match(candidates, axFrame: Rect(panel)))
    XCTAssertNil(NativeWindow.match(candidates, axFrame: Rect(panel.offsetBy(dx: 30, dy: 0))))
  }

  func testChoosesOnlyAnOverlappingFloatingWindowInFrontOfTheAXWindow() throws {
    let main = CGRect(x: 40, y: 50, width: 600, height: 400)
    let panel = CGRect(x: 50, y: 60, width: 300, height: 180)
    let rows = [
      row(id: 1, owner: 8, layer: 3, frame: panel),
      row(id: 2, owner: 9, layer: 3, frame: panel.offsetBy(dx: 650, dy: 0)),
      row(id: 7, owner: 9, layer: 3, frame: CGRect(x: 50, y: 60, width: 84, height: 77)),
      row(id: 3, owner: 9, layer: 0, frame: panel),
      row(id: 4, owner: 9, layer: 3, frame: panel),
      row(id: 5, owner: 9, layer: 0, frame: main),
      row(id: 6, owner: 9, layer: 3, frame: panel),
    ]
    let candidates = NativeWindow.candidates(rows, pid: 9)
    let anchor = try XCTUnwrap(NativeWindow.match(candidates, axFrame: Rect(main)))
    XCTAssertEqual(try NativeWindow.surface(candidates, anchor: anchor).id, 4)
    let ambiguous = [row(id: 8, owner: 9, layer: 3, frame: panel.offsetBy(dx: 80, dy: 0))] + rows
    XCTAssertThrowsError(try NativeWindow.surface(NativeWindow.candidates(ambiguous, pid: 9), anchor: anchor))
  }

  func testChoosesAnAttachedMenuAboveAPanelAtTheSameFloatingLayer() throws {
    let panel = CGRect(x: 50, y: 60, width: 300, height: 180)
    let menu = CGRect(x: 50, y: 80, width: 140, height: 36)
    let candidates = NativeWindow.candidates([
      row(id: 1, owner: 9, layer: 3, frame: menu),
      row(id: 2, owner: 9, layer: 3, frame: panel),
    ], pid: 9)
    let anchor = try XCTUnwrap(NativeWindow.match(candidates, axFrame: Rect(panel)))
    XCTAssertEqual(try NativeWindow.surface(candidates, anchor: anchor).id, 1)
  }

  private func row(id: CGWindowID, owner: pid_t, layer: Int, frame: CGRect) -> [String: Any] {
    [kCGWindowNumber as String: id, kCGWindowOwnerPID as String: owner,
      kCGWindowLayer as String: layer, kCGWindowBounds as String: frame.dictionaryRepresentation]
  }
}
