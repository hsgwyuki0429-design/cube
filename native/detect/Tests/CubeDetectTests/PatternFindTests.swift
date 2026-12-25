// 枠なしのキューブを 1 コマから探す（PatternFind.swift）: 描いた画像で、描いた姿勢が見つかるか
@testable import CubeDetect
import Foundation
import XCTest

final class PatternFindTests: XCTestCase {
    // 黒が 3〜6 個でひとつながりの、枠なし用の模様の例（センター 6 個は 4 つの向きとも・角と辺は正しい向きで紛れにくい組）
    static let CODES: [Int] = {
        let centers = [111, 141, 117, 78, 99, 22]
        let rest = [
            148, 197, 269, 112, 145, 49, 82, 326, 353, 280, 28, 274, 433, 220, 325, 336, 21, 81, 276, 238, 118, 427, 283, 387,
            418, 108, 166, 198, 46, 390, 195, 226, 232, 63, 504, 163, 170, 202, 139, 394, 142, 424, 297, 43, 106, 169, 172, 360,
        ]
        var c = 0, e = 24
        return (0..<54).map { id in
            switch markerKind(id) {
            case 2: return centers[id / 9]
            case 1: e += 1; return rest[e - 1]
            default: c += 1; return rest[c - 1]
            }
        }
    }()
    static let COLORS: [(Int, Int, Int)] = [(240, 240, 235), (190, 40, 35), (40, 180, 80), (235, 230, 50), (235, 130, 40), (30, 70, 150)]
    static let W = 960, H = 540

    /// 揃ったキューブを姿勢 (R, t) で描く（背景は木目のような縞）。姿勢なし = 背景だけ
    private func draw(_ cam: LatticeCamera, _ pose: LatticePose?) -> [UInt8] {
        typealias V = SIMD3<Double>
        let W = Self.W, H = Self.H, cell = PatternFindOptions().cell
        var px = [UInt8](repeating: 255, count: W * H * 4)
        px.withUnsafeMutableBufferPointer { px in
            for y in 0..<H { for x in 0..<W {
                let k = Int(12 * sin(Double(y) * 0.21 + 3 * sin(Double(x) * 0.013))), a = (y * W + x) * 4
                px[a] = UInt8(170 + k); px[a + 1] = UInt8(125 + k); px[a + 2] = UInt8(70 + k)
            } }
            guard let p = pose else { return }
            let v = { (a: [Double]) in V(a[0], a[1], a[2]) }, dot = { (a: V, b: V) in (a * b).sum() }
            // こちらを向いたマスを、写る範囲だけ描く（凸なので重ならない）
            for (id, s) in SLOTS.enumerated() {
                let c = v(mulRV(p.R, s.c)) + v(p.t), n = v(mulRV(p.R, s.n)), b = s.corners[0].map { v(mulRV(p.R, $0)) }
                if dot(n, c) >= 0 { continue }
                let e1 = (b[1] - b[0]) / MARKER_SIDE, e2 = (b[3] - b[0]) / MARKER_SIDE, r = cam.f / c.z * 0.8
                let u0 = cam.cx + cam.f * c.x / c.z, v0 = cam.cy + cam.f * c.y / c.z, nc = dot(n, c)
                for y in max(0, Int(v0 - r))...min(H - 1, Int(v0 + r)) { for x in max(0, Int(u0 - r))...min(W - 1, Int(u0 + r)) {
                    let d = V((Double(x) - cam.cx) / cam.f, (Double(y) - cam.cy) / cam.f, 1)
                    let q = d * (nc / dot(n, d)) - c, u = dot(q, e1), w = dot(q, e2)
                    if abs(u) > 0.5 || abs(w) > 0.5 { continue }
                    var c = abs(u) > 0.47 || abs(w) > 0.47 ? (25, 25, 25) : Self.COLORS[id / 9]
                    let i = Int((u / cell + 1.5).rounded(.down)), j = Int((w / cell + 1.5).rounded(.down))
                    if i >= 0, i < 3, j >= 0, j < 3, Self.CODES[id] >> (j * 3 + i) & 1 == 0 { c = id >= 45 ? (225, 225, 225) : (45, 45, 45) }
                    let a = (y * W + x) * 4
                    px[a] = UInt8(c.0); px[a + 1] = UInt8(c.1); px[a + 2] = UInt8(c.2)
                } }
            }
        }
        return px
    }

    /// 24 通りの向きの違いを除いた傾きの差（度）
    private func off(_ a: LatticePose, _ b: LatticePose) -> Double {
        LATTICE_ORIENTATIONS.map { Q in
            let q = mulRR(b.R, Q.map(Double.init))
            let tr = zip(a.R, q).reduce(0) { $0 + $1.0 * $1.1 }
            return acos(min(1, max(-1, (tr - 1) / 2))) * 180 / .pi
        }.min()!
    }

    func testFind() throws {
        let W = Self.W, H = Self.H, cam = LatticeCamera(f: 1000, cx: Double(W) / 2, cy: Double(H) / 2)
        let finder = PatternFinder(codes: Self.CODES)
        for (w, t) in [([0.6, 0.5, 0.1], [0.0, 0, 15]), ([-0.5, 0.7, 0.9], [1.5, -0.5, 14]), ([0.9, -0.35, 2.0], [-2, 0.6, 17]), ([2.2, 0.6, -0.4], [0.5, 0.3, 18])] {
            let pose = LatticePose(R: expRot(w), t: t), px = draw(cam, pose)
            px.withUnsafeBufferPointer { b in
                let img = PackedImage(data: b.baseAddress!, width: W, height: H, rowBytes: W * 4)
                guard let r = finder.find(img, cam) else { return XCTFail("見つからない: \(w) \(t)") }
                XCTAssertLessThan(off(r.pose, pose), 4, "傾き \(w)")
                XCTAssertLessThan(hypot(r.pose.t[0] - t[0], r.pose.t[1] - t[1]), 0.2, "場所 \(w)")
                XCTAssertGreaterThan(r.slots.count, 6)
                // 横のバッファを縦に直した座標でも同じ姿勢: (x, y) = (高さ − 1 − v, u)
                let up = LatticeCamera(f: cam.f, cx: Double(H - 1) - cam.cy, cy: cam.cx)
                guard let q = finder.find(img, up, rotated: true) else { return XCTFail("縦で見つからない") }
                XCTAssertEqual(q.pose.t[0], -r.pose.t[1], accuracy: 1e-6)
                XCTAssertEqual(q.pose.t[1], r.pose.t[0], accuracy: 1e-6)
                XCTAssertLessThan(off(q.pose, LatticePose(R: mulRR([0, -1, 0, 1, 0, 0, 0, 0, 1], r.pose.R), t: t)), 0.01)
            }
        }
    }

    func testNothing() throws {
        let cam = LatticeCamera(f: 1000, cx: 480, cy: 270), px = draw(cam, nil)
        px.withUnsafeBufferPointer { b in
            XCTAssertNil(PatternFinder(codes: Self.CODES).find(PackedImage(data: b.baseAddress!, width: Self.W, height: Self.H, rowBytes: Self.W * 4), cam))
        }
    }
}
