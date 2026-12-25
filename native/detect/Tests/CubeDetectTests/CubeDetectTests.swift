// JS の検出（src/aruco/quadDetect.ts）と同じ結果になるか。画像は tests/debug/nativeDetect.debug.test.ts が書き出す（CUBEDETECT_FIXTURES=フォルダ）
@testable import CubeDetect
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

    // まとめて計算する二値化が、1 画素ずつ窓を足す素直な計算と同じ（幅の余り・真っ白な画像のあふれも）
    func testThresholdSameAsPlain() {
        var seed: UInt64 = 7
        func rnd() -> Int { seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407; return Int(seed >> 40) }
        let det = QuadDetector()
        for (w, h) in [(64, 40), (95, 33), (161, 24), (24, 24), (200, 14)] {
            for kind in 0..<3 {
                let lum = (0..<w * h).map { _ in UInt8(kind == 0 ? rnd() % 256 : (kind == 1 ? 255 - rnd() % 12 : (rnd() % 9 == 0 ? 0 : 255))) }
                for win in [5, 7, 11, 15] {
                    let half = win / 2
                    let got = det.thresholdForTest(lum, w: w, h: h, win: win, c: 7)
                    for y in 0..<h {
                        for x in 0..<w {
                            var want: UInt8 = 0
                            if y >= half && y < h - half && x >= 8 {
                                var sum = 0
                                for yy in y - half...y + half { for xx in x - half...min(w - 1, x + half) { sum += Int(lum[yy * w + xx]) } }
                                want = (Int(lum[y * w + x]) + 7) * win * win < sum ? 1 : 0
                            }
                            if got[y * w + x] != want { return XCTFail("\(w)×\(h) 種類 \(kind) 窓 \(win) の (\(x), \(y))") }
                        }
                    }
                }
            }
        }
    }

    // カメラの YUV の明るさの面が、1 点ずつの rgb() の最大と同じ（奇数の切り出しも）
    func testYuvFillMaxSameAsRgb() {
        let w = 70, h = 30
        var seed: UInt64 = 3
        func rnd() -> UInt8 { seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407; return UInt8(truncatingIfNeeded: seed >> 40) }
        let yp = (0..<w * h).map { _ in rnd() }, uvp = (0..<w * h / 2).map { _ in rnd() }
        yp.withUnsafeBufferPointer { yb in
            uvp.withUnsafeBufferPointer { ub in
                let img = YUVImage(y: yb.baseAddress!, yRow: w, uv: ub.baseAddress!, uvRow: w, width: w, height: h)
                for r in [Region(x: 0, y: 0, w: w, h: h), Region(x: 3, y: 5, w: 41, h: 17), Region(x: 8, y: 1, w: 33, h: 20)] {
                    let vs = r.w + 9
                    var out = [UInt8](repeating: 1, count: vs * r.h)
                    out.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: vs, region: r) }
                    for y in 0..<r.h {
                        for x in 0..<vs {
                            let c = x < r.w ? img.rgb(r.x + x, r.y + y) : (0, 0, 0)
                            XCTAssertEqual(Int(out[y * vs + x]), max(c.0, max(c.1, c.2)), "(\(x), \(y))")
                        }
                    }
                }
            }
        }
    }

    func testCodes() {
        XCTAssertEqual(UNIQUE54_CODES.count, 54)
        XCTAssertEqual(Set(UNIQUE54_CODES).count, 54)
    }
}

final class MarkerScaleTests: XCTestCase {
    // 小さいシール: 真ん中を中心に広げる（src/aruco/design.ts の growCorners と同じ）
    func testGrow() {
        XCTAssertEqual(LiveDetector.grow([10, 10, 14, 10, 14, 14, 10, 14], 2), [8, 8, 16, 8, 16, 16, 8, 16])
    }

    // 倍率を付けても、見つかる ID は同じで、四隅と辺だけが広がる（続けて検出した 2 枚目の切り出しも）
    func testScaledDetect() throws {
        guard let dir = ProcessInfo.processInfo.environment["CUBEDETECT_FIXTURES"] else { throw XCTSkip("CUBEDETECT_FIXTURES がない") }
        for f in try loadFixtures(dir) where f.region == nil {
            let one = LiveDetector(shrinkSide: .infinity), two = LiveDetector(shrinkSide: .infinity)
            two.markerScale = 2
            f.rgba.withUnsafeBufferPointer { p in
                let img = PackedImage(data: p.baseAddress!, width: f.width, height: f.height, rowBytes: f.width * 4)
                for _ in 0..<2 {
                    let a = one.detect(img), b = two.detect(img)
                    XCTAssertEqual(Set(a.map(\.id)), Set(b.map(\.id)), f.name)
                    for m in b {
                        guard let k = a.first(where: { $0.id == m.id && abs($0.side * 2 - m.side) < 1 }) else { continue }
                        for (x, y) in zip(LiveDetector.grow(k.corners, 2), m.corners) { XCTAssertEqual(x, y, accuracy: 1) }
                    }
                }
            }
        }
    }
}

final class PlacementTests: XCTestCase {
    // シールの貼った位置を直す（src/track/shape/placement.ts の straighten と同じ数になる: tests/placement.test.ts）
    func testStraighten() {
        let c = LiveDetector.straighten([100, 100, 140, 104, 138, 146, 97, 141], 0.1, -0.2, 0.15)
        for (a, b) in zip(c, [92.037, 114.843, 132.456, 113.091, 136.036, 154.797, 95.617, 156.549]) { XCTAssertEqual(a, b, accuracy: 0.001) }
    }

    // 表の、その ID の分だけが直り、表がなければ（ずれが 0 なら）何も変わらない
    func testPlacedDetect() throws {
        guard let dir = ProcessInfo.processInfo.environment["CUBEDETECT_FIXTURES"] else { throw XCTSkip("CUBEDETECT_FIXTURES がない") }
        for f in try loadFixtures(dir) where f.region == nil {
            let plain = LiveDetector(shrinkSide: .infinity), zero = LiveDetector(shrinkSide: .infinity), placed = LiveDetector(shrinkSide: .infinity)
            zero.placement = [Double](repeating: 0, count: 162)
            f.rgba.withUnsafeBufferPointer { p in
                let img = PackedImage(data: p.baseAddress!, width: f.width, height: f.height, rowBytes: f.width * 4)
                let a = plain.detect(img), z = zero.detect(img)
                XCTAssertEqual(a.map(\.corners), z.map(\.corners), f.name)
                guard let first = a.first else { return }
                var table = [Double](repeating: 0, count: 162)
                table[first.id * 3] = 0.1
                table[first.id * 3 + 2] = 0.05
                placed.placement = table
                let b = placed.detect(img)
                XCTAssertEqual(a.map(\.id), b.map(\.id), f.name)
                for (m, g) in zip(a, b) { XCTAssertEqual(g.corners, m.id == first.id ? LiveDetector.straighten(m.corners, 0.1, 0, 0.05) : m.corners, f.name) }
            }
        }
    }
}
