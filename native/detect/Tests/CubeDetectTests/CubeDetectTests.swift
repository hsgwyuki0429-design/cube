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
                var img = YUVImage(y: yb.baseAddress!, yRow: w, uv: ub.baseAddress!, uvRow: w, width: w, height: h)
                for lift in [YUVImage.off, 12] { img.blueLift = lift; for r in [Region(x: 0, y: 0, w: w, h: h), Region(x: 3, y: 5, w: 41, h: 17), Region(x: 8, y: 1, w: 33, h: 20)] {
                    let vs = r.w + 9
                    var out = [UInt8](repeating: 1, count: vs * r.h)
                    out.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: vs, region: r) }
                    for y in 0..<r.h {
                        for x in 0..<vs {
                            let c = x < r.w ? img.rgb(r.x + x, r.y + y) : (0, 0, 0)
                            XCTAssertEqual(Int(out[y * vs + x]), max(c.0, max(c.1, c.2)), "(\(x), \(y))")
                        }
                    }
                } }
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

final class BlueBodyTests: XCTestCase {
    // 青い本体に、黒い枠をじかに貼ったシール（電球の下: 青は黒とほぼ同じ明るさ）。青みを足した明るさなら読め、足さなければ読めない
    func testBlueWithoutRim() {
        let w = 200, h = 120, cell = 8
        // 黄（黒の色を覚えさせる）と青のマーカーを 1 つずつ。色は実際の 240fps の動画で測った値
        let faces: [(id: Int, x: Int, body: [Double], ink: [Double])] = [(27, 30, [233, 217, 46], [69, 63, 31]), (45, 120, [62, 66, 70], [57, 53, 39])]
        var rgb = [[Double]](repeating: [150, 120, 90], count: w * h)
        for f in faces {
            for y in 0..<80 {
                for x in 0..<80 {
                    let i = y / cell - 2, j = x / cell - 2 // 5×5 のマスの外は本体の色
                    let inside = i >= 0 && i < 5 && j >= 0 && j < 5
                    let bit = i > 0 && i < 4 && j > 0 && j < 4 && (UNIQUE54_CODES[f.id] >> ((i - 1) * 3 + j - 1)) & 1 == 1
                    rgb[(y + 20) * w + x + f.x - 10] = inside && !bit ? f.ink : f.body
                }
            }
        }
        // BT.709 のフルレンジ
        let ys = rgb.map { UInt8((0.2126 * $0[0] + 0.7152 * $0[1] + 0.0722 * $0[2]).rounded()) }
        var uv = [UInt8](repeating: 128, count: w * h / 2)
        for y in 0..<h / 2 {
            for x in 0..<w / 2 {
                let p = rgb[2 * y * w + 2 * x], l = 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
                uv[y * w + 2 * x] = UInt8((128 + (p[2] - l) / 1.8556).rounded())
                uv[y * w + 2 * x + 1] = UInt8((128 + (p[0] - l) / 1.5748).rounded())
            }
        }
        ys.withUnsafeBufferPointer { yb in
            uv.withUnsafeBufferPointer { ub in
                let img = YUVImage(y: yb.baseAddress!, yRow: w, uv: ub.baseAddress!, uvRow: w, width: w, height: h)
                for on in [false, true] {
                    let det = LiveDetector(shrinkSide: .infinity)
                    det.blueBody = on
                    var ids = Set<Int>()
                    for _ in 0..<30 { ids = Set(det.detect(img).map(\.id)) }
                    XCTAssertEqual(ids, on ? [27, 45] : [27])
                }
            }
        }
    }

    // 黒では、足した後も元の明るさと同じ
    func testLift() {
        XCTAssertEqual(LiveDetector.lift([55, 53, 39]), 24)
        XCTAssertEqual(LiveDetector.lift([45, 45, 45]), 0)
    }
}

/// 枠なしのシール（PatternRead.swift・PatternFollow.swift・PatternFind.swift）: 揃ったキューブを描いて読む
final class PatternTests: XCTestCase {
    let W = 640, H = 480
    lazy var cam = LatticeCamera(f: 900, cx: 320, cy: 240)
    let side = MARKER_SIDE / 2 // 6.7mm
    // マス s（シールの ID も s）の暗さを、点 (x, y)（真ん中から・マスの間隔 = 1）で
    private func ink(_ s: Int, _ x0: Double, _ y0: Double) -> UInt8 {
        var (x, y) = (x0, y0)
        if let t = table {
            let dx = x0 - t[s * 3], dy = y0 - t[s * 3 + 1], cs = cos(t[s * 3 + 2]), sn = sin(t[s * 3 + 2])
            (x, y) = (cs * dx + sn * dy, cs * dy - sn * dx)
        }
        let u = Int(((x / side + 0.5) * 3).rounded(.down)), v = Int(((y / side + 0.5) * 3).rounded(.down))
        let body: UInt8 = s / 9 == 5 ? 110 : 200, face = printed && max(abs(x), abs(y)) < 0.59 * side ? ground[s / 9] : body
        guard u >= 0, u < 3, v >= 0, v < 3 else { return face }
        return (codes[s] >> (v * 3 + u)) & 1 == 1 ? face : s / 9 == 5 ? 235 : 40
    }

    /// 塗る模様
    private var codes = BARE54_CODES
    /// 貼った位置と角度（ID ごとに 右・下・時計回り）。nil なら真ん中にまっすぐ
    private var table: [Double]?
    /// 面の色（U R F D L B の CbCr）
    private let tint: [(UInt8, UInt8)] = [(128, 128), (110, 200), (100, 70), (30, 140), (50, 175), (190, 100)]
    /// 刷ったシールの地の色が、本体の色と違う（実物の写真の比。緑と赤は暗く、青は明るい）。シールは模様より少し大きい
    private var printed = false
    private let ground: [UInt8] = [200, 155, 104, 182, 163, 134]

    /// 画像（rotated: ネイティブ版と同じ横のバッファ）と、枠ありのマーカー
    private func shoot(_ pose: LatticePose, _ turn: LatticeTurn?, rotated: Bool) -> (y: [UInt8], uv: [UInt8], markers: [LatticeMarker], truth: [Int: [Double]]) {
        let w = rotated ? H : W, h = rotated ? W : H
        var Y = [UInt8](repeating: 30, count: w * h), uv = [UInt8](repeating: 128, count: w * h / 2)
        let P = SlotProj()
        P.project(cam, Rigid(pose), turn)
        var ms: [LatticeMarker] = []
        var truth: [Int: [Double]] = [:]
        for q in 0..<P.seenN[3] {
            let s = P.seen[3 * 54 + q]
            XCTAssertTrue(P.corners(s))
            let c = (0..<8).map { P.p[s * 10 + 2 + $0] }
            truth[s] = c
            ms.append(LatticeMarker(id: s, corners: c, side: hypot(c[2] - c[0], c[3] - c[1])))
            // マスの面を細かく分けて塗る（四隅から。遠近は射影のまま 3 次元で）
            let sl = SLOTS[s], b = sl.corners[0], n = 170
            let add = YUVImage.offsets(Int(tint[s / 9].0), Int(tint[s / 9].1)), lift = max(add.r, add.g)
            for j in 0..<n { for i in 0..<n {
                let x = (Double(i) + 0.5) / Double(n) - 0.5, y = (Double(j) + 0.5) / Double(n) - 0.5
                if max(abs(x), abs(y)) > 0.47 { continue }
                var p = sl.c
                for a in 0..<3 {
                    let dx: Double = b[1][a] - b[0][a], dy: Double = b[3][a] - b[0][a]
                    p[a] += (x * dx + y * dy) / MARKER_SIDE
                }
                if let t = turn, sl.pos[t.axis] == t.layer { p = mulRV(PatternReader.axisRot(t.axis, t.angle), p) }
                let r = mulRV(pose.R, p), z = r[2] + pose.t[2]
                let u = Int((cam.cx + cam.f * (r[0] + pose.t[0]) / z).rounded()), v = Int((cam.cy + cam.f * (r[1] + pose.t[1]) / z).rounded())
                if u < 0 || v < 0 || u >= W || v >= H { continue }
                // 当てはめの (u, v) = バッファの (v, 高さ − 1 − u)
                let (px, py) = rotated ? (v, h - 1 - u) : (u, v)
                // 読むときの明るさ max(R, G) が ink になるように
                Y[py * w + px] = UInt8(max(0, Int(ink(s, x, y)) - lift))
                (uv[py / 2 * w + px / 2 * 2], uv[py / 2 * w + px / 2 * 2 + 1]) = tint[s / 9]
            } }
        }
        return (Y, uv, ms, truth)
    }

    /// centers: センターも枠なし（枠ありのマーカーは 1 枚もないので、最初の姿勢はかたまりの並びから）
    private func run(rotated: Bool, turning: Double, centers: Bool = false) {
        var o = PatternOptions()
        o.cell = side / 3
        let follower = PatternFollower(cam: cam, reader: PatternReader(centers: centers, options: o))
        let R0 = expRot([0.5, 0.6, 0.15])
        var got = 0, all = 0
        for k in 0..<6 {
            let pose = LatticePose(R: orthonormal(mulRR(expRot([0.004 * Double(k), 0.006 * Double(k), 0]), R0)), t: [0.1 + 0.01 * Double(k), 0, 11])
            let turn = turning == 0 || k < 3 ? nil : LatticeTurn(axis: 1, layer: 1, angle: turning * Double((k - 2) * (k - 2)) / 5)
            let s = shoot(pose, turn, rotated: rotated)
            let w = rotated ? H : W, h = rotated ? W : H
            let ms = s.y.withUnsafeBufferPointer { y in s.uv.withUnsafeBufferPointer { c in
                follower.step(Double(k) * 1000 / 240, YUVImage(y: y.baseAddress!, yRow: w, uv: c.baseAddress!, uvRow: w, width: w, height: h), s.markers.filter { !centers && markerKind($0.id) == 2 }, rotated: rotated)
            } }
            if k == 0 { continue }
            for m in ms where centers || markerKind(m.id) != 2 {
                guard let c = s.truth[m.id] else { XCTFail("見えない \(m.id) を読んだ"); continue }
                // 真ん中は模様から。四隅の向きと大きさは予測した姿勢のまま
                for i in 0..<2 { XCTAssertEqual((m.corners[i] + m.corners[i + 4]) / 2, (c[i] + c[i + 4]) / 2, accuracy: turn == nil ? 1 : 1.5, "\(k) \(m.id)") }
                for i in 0..<8 { XCTAssertEqual(m.corners[i], c[i], accuracy: turn == nil ? 1.5 : 5, "\(k) \(m.id)") }
                got += 1
            }
            // 斜めすぎないものだけ数える
            for (id, c) in s.truth where centers || markerKind(id) != 2 {
                var area = 0.0, long = 0.0
                for i in 0..<4 {
                    let a = 2 * i, b = (2 * i + 2) % 8
                    area += (c[a] * c[b + 1] - c[b] * c[a + 1]) / 2
                    long = max(long, hypot(c[b] - c[a], c[b + 1] - c[a + 1]))
                }
                if abs(area) > 0.3 * long * long { all += 1 }
            }
        }
        XCTAssertGreaterThan(all, 30)
        XCTAssertGreaterThan(Double(got), 0.95 * Double(all))
    }

    func testStill() { run(rotated: false, turning: 0) }
    func testRotatedBuffer() { run(rotated: true, turning: 0) }
    func testTurning() { run(rotated: false, turning: 0.12) }
    func testNoFrames() { run(rotated: true, turning: 0.12, centers: true) }
    func testPrintedColors() {
        printed = true
        run(rotated: true, turning: 0.12, centers: true)
        testAnyAngle()
    }

    /// 1 コマずつ通して、読めた割合（斜めすぎないマスのうち）。pose が nil のコマは何も写っていない
    private func follow(_ frames: [(pose: LatticePose?, turn: LatticeTurn?)]) -> [Double] {
        var o = PatternOptions()
        o.cell = side / 3
        let follower = PatternFollower(cam: cam, reader: PatternReader(centers: true, options: o))
        return frames.enumerated().map { k, f in
            let s = f.pose.map { shoot($0, f.turn, rotated: false) }
            let y = s?.y ?? [UInt8](repeating: 30, count: W * H), uv = s?.uv ?? [UInt8](repeating: 128, count: W * H / 2)
            let ms = y.withUnsafeBufferPointer { y in uv.withUnsafeBufferPointer { c in
                follower.step(Double(k) * 1000 / 240, YUVImage(y: y.baseAddress!, yRow: W, uv: c.baseAddress!, uvRow: W, width: W, height: H), [])
            } }
            guard let s, let p = f.pose else { XCTAssertTrue(ms.isEmpty, "\(k)"); return 0 }
            // 正面を向いたマス（読めるはず）
            let all = s.truth.keys.filter { id in
                let sl = SLOTS[id], spun = f.turn.map { sl.pos[$0.axis] == $0.layer ? PatternReader.axisRot($0.axis, $0.angle) : nil } ?? nil
                let n = mulRV(p.R, spun.map { mulRV($0, sl.n) } ?? sl.n), c = mulRV(p.R, spun.map { mulRV($0, sl.c) } ?? sl.c), v = (0..<3).map { c[$0] + p.t[$0] }
                return -(n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) / (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).squareRoot() > 0.4
            }
            for m in ms {
                guard let c = s.truth[m.id] else { XCTFail("\(k): 見えない \(m.id) を読んだ"); continue }
                for i in 0..<2 { XCTAssertEqual((m.corners[i] + m.corners[i + 4]) / 2, (c[i] + c[i + 4]) / 2, accuracy: 3, "\(k) \(m.id)") }
            }
            return Double(all.filter { id in ms.contains { $0.id == id } }.count) / Double(all.count)
        }
    }

    /// 1 コマ目から見つかる（いろいろな向き・大きさ・場所）
    func testFindsAtOnce() {
        for (k, w) in [[0.5, 0.6, 0.15], [0.6, -0.7, 0], [-0.55, 0.5, 0.8], [0.4, 0.75, -0.5], [0.62, 0.62, 2.2]].enumerated() {
            let r = follow([(LatticePose(R: orthonormal(expRot(w)), t: [0.4 - 0.3 * Double(k), 0.2 * Double(k) - 0.4, 10 + 1.5 * Double(k)]), nil)])
            XCTAssertGreaterThan(r[0], 0.8, "\(k)")
        }
    }

    /// 0.1 秒隠れて、少し動いた所に、層が回っている途中で出てきても、すぐ読める
    func testComesBack() {
        let R0 = expRot([0.5, 0.6, 0.15]), a = LatticePose(R: orthonormal(R0), t: [0, 0, 11]), b = LatticePose(R: orthonormal(mulRR(expRot([0.1, 0.25, 0.1]), R0)), t: [1.2, -0.5, 11.5])
        let r = follow([(a, nil), (a, nil), (a, nil)] + (0..<24).map { _ in (nil, nil) } + (0..<12).map { (b, LatticeTurn(axis: 1, layer: 1, angle: 0.3 + 0.03 * Double($0))) })
        XCTAssertGreaterThan(r[2], 0.8)
        XCTAssertGreaterThan(r[27 + 8], 0.8)
        XCTAssertGreaterThan(r[27 + 11], 0.8)
    }

    /// 層が 1 コマに 7° ずつ急に回り始めても見失わない（横の層と縦の層）
    func testFastTurns() {
        let p = LatticePose(R: orthonormal(expRot([0.5, 0.6, 0.15])), t: [0, 0, 11]), q = Double.pi / 2
        // shoot の ID は回す前のマスの番号なので、回り終わりの手前まで
        var f: [(pose: LatticePose?, turn: LatticeTurn?)] = [(p, nil), (p, nil), (p, nil)]
        for k in 1...12 { f.append((p, LatticeTurn(axis: 1, layer: 1, angle: min(0.12 * Double(k), q - 0.05)))) }
        for (k, r) in follow(f).enumerated() { XCTAssertGreaterThan(r, 0.7, "\(k)") }
        f = [(p, nil), (p, nil), (p, nil)]
        for k in 1...12 { f.append((p, LatticeTurn(axis: 0, layer: 1, angle: -min(0.12 * Double(k), q - 0.05)))) }
        for (k, r) in follow(f).enumerated() { XCTAssertGreaterThan(r, 0.7, "\(k)") }
    }

    /// でたらめな映像・いろいろな大きさでも止まらない
    func testNoise() {
        var seed: UInt64 = 7
        let rnd = { () -> Double in
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            return Double(seed >> 40) / Double(1 << 24)
        }
        var o = PatternOptions()
        o.cell = side / 3
        let reader = PatternReader(centers: true, options: o), p = LatticePose(R: orthonormal(expRot([0.5, 0.6, 0.15])), t: [0, 0, 11])
        let cube = shoot(p, nil, rotated: false).y, uv = [UInt8](repeating: 128, count: W * H / 2)
        for round in 0..<6 {
            let follower = PatternFollower(cam: cam, reader: reader)
            var t = 0.0
            for k in 0..<30 {
                var y = k % 7 == 0 ? cube : [UInt8](repeating: 180, count: W * H)
                // 模様くらいの大きさの、白と黒の点
                for _ in 0..<(40 * round) {
                    let r = 2 + Int(rnd() * 16), x0 = Int(rnd() * Double(W - r)), y0 = Int(rnd() * Double(H - r)), c: UInt8 = rnd() < 0.5 ? 20 : 250
                    for j in 0..<r { for i in 0..<r where rnd() < 0.8 { y[(y0 + j) * W + x0 + i] = c } }
                }
                t += rnd() < 0.1 ? rnd() * 400 - 50 : 4.17
                let w = 120 + 2 * Int(rnd() * 260), h = 100 + 2 * Int(rnd() * 190)
                _ = y.withUnsafeBufferPointer { y in uv.withUnsafeBufferPointer { c in
                    follower.step(t, YUVImage(y: y.baseAddress!, yRow: W, uv: c.baseAddress!, uvRow: W, width: k % 3 == 0 ? W : w, height: k % 3 == 0 ? H : h), [], rotated: k % 5 == 4)
                } }
            }
        }
    }

    /// ばらばらの角度に貼ったシール: 揃えたキューブを見せると写ったままの四隅が読め、その位置と角度を渡せば、ふだんの読みでも読める
    func testAnyAngle() { anyAngle() }

    /// 54 枚とも違う形の模様でも同じ
    func testAnyAngleAll54() {
        codes = ALL54_CODES
        defer { codes = BARE54_CODES }
        anyAngle()
    }

    private func anyAngle() {
        var t: [Double] = []
        for id in 0..<54 {
            let x = Double(id), deg = Double((id * 47) % 360 - 180)
            t += [0.03 * sin(x * 7), 0.03 * cos(x * 5), deg * Double.pi / 180]
        }
        table = t
        defer { table = nil }
        let learner = PatternLearner(centers: true, codes: codes, cell: side / 3)
        var o = PatternOptions()
        o.cell = side / 3
        let follower = PatternFollower(cam: cam, reader: PatternReader(centers: true, codes: codes, options: o, placement: t))
        let R0 = mulRR(expRot([0.6, 0, 0]), expRot([0, 0.75, 0])), h = MARKER_SIDE / 2 // 3 つの面が見える向き
        var learned = 0, read = 0, all = 0
        for k in 0..<8 {
            let pose = LatticePose(R: orthonormal(mulRR(expRot([0.01 * Double(k), 0.015 * Double(k), 0]), R0)), t: [0.1 + 0.01 * Double(k), 0, 11])
            let s = shoot(pose, nil, rotated: true)
            let (raw, ms) = s.y.withUnsafeBufferPointer { y in s.uv.withUnsafeBufferPointer { c in
                let img = YUVImage(y: y.baseAddress!, yRow: H, uv: c.baseAddress!, uvRow: H, width: H, height: W)
                return (learner.step(Double(k) * 40, img, cam, [], rotated: true), follower.step(Double(k) * 40, img, [], rotated: true))
            } }
            if k < 4 { continue }
            all += s.truth.count
            for m in raw {
                guard s.truth[m.id] != nil else { XCTFail("見えない \(m.id) を読んだ"); continue }
                learned += 1
                let pl = PatternReader.plane(m.id, cam, pose, nil), a = t[m.id * 3 + 2]
                // 何回か回しても同じ模様は、どれか 1 つと合えばよい
                var far = Double.infinity
                var turned = codes[m.id]
                for q in 0..<4 {
                    if turned == codes[m.id] {
                        let b = a + Double(q) * Double.pi / 2, cs = cos(b), sn = sin(b)
                        var most = 0.0
                        for (i, p) in [(-h, -h), (h, -h), (h, h), (-h, h)].enumerated() {
                            let x = t[m.id * 3] + cs * p.0 - sn * p.1, y = t[m.id * 3 + 1] + sn * p.0 + cs * p.1
                            let e = pl.at(x, y)
                            most = max(most, hypot(e.0 - m.corners[2 * i], e.1 - m.corners[2 * i + 1]))
                        }
                        far = min(far, most)
                    }
                    var next = 0
                    for i in 0..<9 where (turned >> i) & 1 == 1 { next |= 1 << (i % 3 * 3 + 2 - i / 3) }
                    turned = next
                }
                XCTAssertLessThan(far, 7, "\(k) \(m.id)")
            }
            for m in ms {
                guard let c = s.truth[m.id] else { XCTFail("見えない \(m.id) を読んだ"); continue }
                read += 1
                for i in 0..<8 { XCTAssertEqual(m.corners[i], c[i], accuracy: 2, "\(k) \(m.id)") }
            }
        }
        XCTAssertGreaterThan(Double(learned), 0.7 * Double(all))
        XCTAssertGreaterThan(Double(read), 0.7 * Double(all))
    }

    /// 1 つの面しか見えず、カメラのぼけで模様がにじんでいても、覚える間の読みが始まる（6 面とも）
    func testLearnsFromOneFace() { oneFace() }
    func testLearnsFromOneFaceAll54() {
        codes = ALL54_CODES
        defer { codes = BARE54_CODES }
        oneFace()
    }
    /// 縦横 ±r の平均を 2 回
    private func blur(_ y: [UInt8], _ w: Int, _ r: Int) -> [UInt8] {
        var y = y
        for step in [1, w, 1, w] {
            var out = y
            for i in (r * step)..<(y.count - r * step) {
                var a = 0
                for k in -r...r { a += Int(y[i + k * step]) }
                out[i] = UInt8(a / (2 * r + 1))
            }
            y = out
        }
        return y
    }
    private func oneFace() {
        var t: [Double] = []
        for id in 0..<54 {
            let x = Double(id)
            t += [0.02 * sin(x * 7), 0.02 * cos(x * 5), 0.1 * sin(x * 3)]
        }
        table = t
        defer { table = nil }
        let q = Double.pi / 2
        for (f, w) in [[q, 0, 0], [0, -q, 0], [0, 0, 0], [-q, 0, 0], [0, q, 0], [0, 2 * q, 0]].enumerated() {
            let learner = PatternLearner(centers: true, codes: codes, cell: side / 3)
            var read = Set<Int>()
            for k in 0..<8 {
                let pose = LatticePose(R: orthonormal(mulRR(expRot([0.08 + 0.01 * Double(k), 0.06, 0.05]), expRot(w))), t: [0.1, 0.02 * Double(k), 11])
                let s = shoot(pose, nil, rotated: true)
                let ms = blur(s.y, H, 4).withUnsafeBufferPointer { y in s.uv.withUnsafeBufferPointer { c in
                    learner.step(Double(k) * 40, YUVImage(y: y.baseAddress!, yRow: H, uv: c.baseAddress!, uvRow: H, width: H, height: W), cam, [], rotated: true)
                } }
                for m in ms {
                    guard let c = s.truth[m.id] else { XCTFail("見えない \(m.id) を読んだ"); continue }
                    for i in 0..<2 { XCTAssertEqual((m.corners[i] + m.corners[i + 4]) / 2, (c[i] + c[i + 4]) / 2, accuracy: 4, "\(k) \(m.id)") }
                    read.insert(m.id)
                }
            }
            XCTAssertGreaterThanOrEqual(read.count, 8, "\(f) の面: \(read.sorted())")
        }
    }

    /// 本体の外側の四角から、少し違う姿勢を合わせ直す
    func testBodyEdge() {
        table = [Double](repeating: 0, count: 162)
        defer { table = nil }
        for (k, w) in [[0.6, 0, 0], [0.5, 0.1, 0.4]].enumerated() {
            let pose = LatticePose(R: orthonormal(mulRR(expRot(w), expRot([0, 0.75, 0]))), t: [0.1, 0, 11])
            let from = LatticePose(R: orthonormal(mulRR(expRot([0.03, -0.02, 0.02]), pose.R)), t: [0.15, -0.04, 11])
            let s = shoot(pose, nil, rotated: true)
            let p = s.y.withUnsafeBufferPointer { y in s.uv.withUnsafeBufferPointer { c in
                BodyEdge.fit(YUVImage(y: y.baseAddress!, yRow: H, uv: c.baseAddress!, uvRow: H, width: H, height: W), cam, from, size: nil, rotated: true)
            } }
            guard let p else { XCTFail("辺が見つからない \(k)"); continue }
            XCTAssertEqual(p.size, 1, accuracy: 0.03)
            for i in 0..<9 { XCTAssertEqual(p.pose.R[i], pose.R[i], accuracy: 0.008) }
            for i in 0..<2 { XCTAssertEqual(p.pose.t[i], pose.t[i], accuracy: 0.015) }
        }
    }

    /// 右の層が少しずれて「回っている」と見ているときに、左の層が回り始めた（見える模様は 1 つだけ）: 左の層の予測も並べて出す
    func testOtherLayerStarts() {
        let pose = LatticePose(R: expRot([0.6, 0, 0]), t: [0, 0, 11]), slip = LatticeTurn(axis: 0, layer: 1, angle: -0.08)
        // 見えているマス。左の層は 1 つだけ
        let seen = (0..<54).filter { s in
            let c = mulRV(pose.R, SLOTS[s].c), n = mulRV(pose.R, SLOTS[s].n)
            return n[0] * c[0] + n[1] * c[1] + n[2] * (c[2] + 11) < -2 && SLOTS[s].pos[0] >= 0
        }
        guard let lone = (0..<54).first(where: { SLOTS[$0].pos == [-1, 0, -1] && SLOTS[$0].n[2] < -0.5 }) else { return XCTFail("マスがない") }
        let shot = { (left: Double) -> [PatternSpot] in (seen + [lone]).map { s in
            let x = SLOTS[s].pos[0], c = mulRV(pose.R, x == 0 ? SLOTS[s].c : mulRV(PatternReader.axisRot(0, x > 0 ? slip.angle : left), SLOTS[s].c))
            return PatternSpot(s: s, id: s, u: self.cam.cx + self.cam.f * c[0] / (c[2] + 11), v: self.cam.cy + self.cam.f * c[1] / (c[2] + 11), again: true)
        } }
        XCTAssertGreaterThan(seen.count, 5)
        var g = PatternGuess(0, pose, slip)
        XCTAssertNil(g.update(4.17, shot(0), cam))
        let r = g.update(8.34, shot(0.15), cam)
        XCTAssertEqual(r?.turn?.axis, 0)
        XCTAssertEqual(r?.turn?.layer, -1)
        XCTAssertEqual(r?.turn?.angle ?? 0, 0.15, accuracy: 0.06)
    }

    func testPieceTurnHome() {
        for s in 0..<54 where markerKind(s) != 2 { XCTAssertEqual(PatternReader.pieceTurn(s, s), 0) }
    }
}
