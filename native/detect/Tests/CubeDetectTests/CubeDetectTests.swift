// JS の検出（src/aruco/quadDetect.ts）と同じ結果になるか。画像は tests/debug/nativeDetect.debug.test.ts が書き出す（CUBEDETECT_FIXTURES=フォルダ）
import CubeDetect
import XCTest

final class CubeDetectTests: XCTestCase {
    func testSameAsJs() throws {
        guard let dir = ProcessInfo.processInfo.environment["CUBEDETECT_FIXTURES"] else { throw XCTSkip("CUBEDETECT_FIXTURES がない") }
        let fixtures = try loadFixtures(dir)
        XCTAssertFalse(fixtures.isEmpty)
        let det = QuadDetector()
        var total = 0
        for f in fixtures {
            let found = f.rgba.withUnsafeBufferPointer { p in
                det.detect(PackedImage(data: p.baseAddress!, width: f.width, height: f.height, rowBytes: f.width * 4), region: f.region)
            }
            let c = compare(f.markers, found)
            XCTAssertEqual(c.jsOnly, [], "\(f.name): JS だけ")
            XCTAssertEqual(c.swiftOnly, [], "\(f.name): Swift だけ")
            XCTAssertEqual(c.differ, [], "\(f.name): 値が違う")
            total += c.same
        }
        XCTAssertGreaterThan(total, fixtures.count * 5)
    }

    // ID の読めない四角（QuadOptions.unread）も JS と同じ並び・同じ四隅で、マーカーは unread なしと同じ
    func testUnreadSameAsJs() throws {
        guard let dir = ProcessInfo.processInfo.environment["CUBEDETECT_FIXTURES"] else { throw XCTSkip("CUBEDETECT_FIXTURES がない") }
        let fixtures = try loadFixtures(dir)
        var opt = QuadOptions()
        opt.unread = true
        let det = QuadDetector(options: opt)
        var total = 0
        for f in fixtures {
            let found = f.rgba.withUnsafeBufferPointer { p in
                det.detect(PackedImage(data: p.baseAddress!, width: f.width, height: f.height, rowBytes: f.width * 4), region: f.region)
            }
            let c = compare(f.markers, found)
            XCTAssertTrue(c.jsOnly.isEmpty && c.swiftOnly.isEmpty && c.differ.isEmpty, "\(f.name): unread ありでマーカーが違う")
            XCTAssertEqual(det.unread.count, f.unread.count, "\(f.name): 四角の数")
            for (a, b) in zip(f.unread, det.unread) {
                XCTAssertEqual(a.corners, b.corners, "\(f.name): 四角の四隅")
                // 辺の長さは JS の Math.hypot が JIT の段で最後の 1 ビットが変わる（同じ JS でも）ので、マーカーの辺と同じく差 1e-9 まで
                XCTAssertEqual(a.side, b.side, accuracy: 1e-9, "\(f.name): 四角の辺")
            }
            total += f.unread.count
        }
        XCTAssertGreaterThan(total, 0)
    }

    // カメラの YUV（BT.709 のフルレンジ・4:2:0）にした画像でも、ほぼ同じマーカーが読める（色の変換が違うので値までは比べない。合成の画像は
    // 色の解像度が半分になって 1 割ほど落ちる。実機の書き出しのフレームはもともと YUV なのでほぼ同じ）
    func testYuv() throws {
        guard let dir = ProcessInfo.processInfo.environment["CUBEDETECT_FIXTURES"] else { throw XCTSkip("CUBEDETECT_FIXTURES がない") }
        let det = QuadDetector()
        var js = 0, same = 0
        for f in try loadFixtures(dir) where f.region == nil {
            let w = f.width, h = f.height
            var yp = [UInt8](repeating: 0, count: w * h)
            var uvp = [UInt8](repeating: 128, count: w * (h / 2))
            let c = { (v: Double) -> UInt8 in UInt8(max(0, min(255, v.rounded()))) }
            for y in 0..<h {
                for x in 0..<w {
                    let i = (y * w + x) * 4
                    let r = Double(f.rgba[i]), g = Double(f.rgba[i + 1]), b = Double(f.rgba[i + 2])
                    yp[y * w + x] = c(0.2126 * r + 0.7152 * g + 0.0722 * b)
                    if x % 2 == 0 && y % 2 == 0 {
                        uvp[(y / 2) * w + x] = c(128 + (b - (0.2126 * r + 0.7152 * g + 0.0722 * b)) / 1.8556)
                        uvp[(y / 2) * w + x + 1] = c(128 + (r - (0.2126 * r + 0.7152 * g + 0.0722 * b)) / 1.5748)
                    }
                }
            }
            let found = yp.withUnsafeBufferPointer { yb in
                uvp.withUnsafeBufferPointer { ub in
                    det.detect(YUVImage(y: yb.baseAddress!, yRow: w, uv: ub.baseAddress!, uvRow: w, width: w, height: h))
                }
            }
            if ProcessInfo.processInfo.environment["YUV_EACH"] != nil { print(f.name, f.markers.count, f.markers.filter { m in found.contains { $0.id == m.id } }.count, found.count) }
            js += f.markers.count
            let cen = { (c: [Double]) -> (Double, Double) in ((c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4) }
            same += f.markers.filter { m in
                found.contains { let a = cen($0.corners), b = cen(m.corners); return $0.id == m.id && hypot(a.0 - b.0, a.1 - b.1) < 1 }
            }.count
        }
        XCTAssertGreaterThan(js, 0)
        XCTAssertGreaterThanOrEqual(Double(same), Double(js) * 0.85, "YUV で読めた \(same)/\(js)")
        print("YUV で JS と同じ所に読めた \(same)/\(js)")
    }

    func testCodes() {
        XCTAssertEqual(UNIQUE54_CODES.count, 54)
        XCTAssertEqual(Set(UNIQUE54_CODES).count, 54)
    }
}
