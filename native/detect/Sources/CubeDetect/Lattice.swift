// キューブ当てはめ（src/track/shape/lattice.ts の LatticeTracker を Swift に移したもの）。毎フレーム、3×3×3 の格子（54 マス）を画像に写し、
// 読めたマーカーと ID の読めない四角が全部いちばんよく合う傾き・場所・回っている層の角度を探す。出すものも JS と同じ（姿勢・層・読み・回し終わり）。
// 同じ設定なら JS と 1 ビットまで同じ答えにする（tests/debug/nativeLattice.debug.test.ts → swift test --filter Lattice）。そのため足し算・掛け算の
// 順番は JS のままにし、軽くするのは、使わない計算を飛ばす・同じ計算を使い回す所だけ。Math.hypot・Math.round・Math.max は JS と同じ値になる形で書く（JSMath）
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

public struct LatticeCamera {
    public var f: Double
    public var cx: Double
    public var cy: Double
    public init(f: Double, cx: Double, cy: Double) { self.f = f; self.cx = cx; self.cy = cy }
}

public struct LatticePose: Equatable {
    public var R: [Double] // 3×3 行優先
    public var t: [Double]
    public init(R: [Double], t: [Double]) { self.R = R; self.t = t }
}

public struct LatticeMarker {
    public var id: Int
    public var corners: [Double] // x0,y0..x3,y3（印刷した左上・右上・右下・左下）
    public var side: Double
    public init(id: Int, corners: [Double], side: Double) { self.id = id; self.corners = corners; self.side = side }
}

public struct LatticeQuad {
    public var corners: [Double]
    public var side: Double
    public init(corners: [Double], side: Double) { self.corners = corners; self.side = side }
}

public struct FitOptions {
    public var tol = 0.2
    public var tolMin = 3.0
    public var quadWeight = 0.5
    public var iterations = 8
    public init() {}
}

public struct LatticeTurn: Equatable {
    public var axis: Int
    public var layer: Int
    public var angle: Double
    public init(axis: Int, layer: Int, angle: Double) { self.axis = axis; self.layer = layer; self.angle = angle }
}

// JS の数の関数と同じ値
enum JSMath {
    // V8 の Math.hypot（いちばん大きい値で割ってカハンの和）
    @inline(__always) static func hypot3(_ a: Double, _ b: Double, _ c: Double) -> Double {
        let x = abs(a), y = abs(b), z = abs(c)
        if a.isNaN || b.isNaN || c.isNaN { return x == .infinity || y == .infinity || z == .infinity ? .infinity : .nan }
        var m = 0.0
        if x > m { m = x }
        if y > m { m = y }
        if z > m { m = z }
        if m == .infinity { return .infinity }
        if m == 0 { return 0 }
        // カハンの和を 3 つ分ひらいたもの（1 つ目の足しは誤差 0）
        let a1 = x / m, b1 = y / m, c1 = z / m
        let s1 = a1 * a1, s2 = b1 * b1
        let p2 = s1 + s2
        let s3 = c1 * c1 - ((p2 - s1) - s2)
        let sum = p2 + s3
        return sum.squareRoot() * m
    }

    static func hypot<C: Collection>(_ vs: C) -> Double where C.Element == Double {
        if vs.isEmpty { return 0 }
        var m = 0.0
        var nan = false
        for v in vs {
            if v.isNaN { nan = true } else if abs(v) > m { m = abs(v) }
        }
        if m == .infinity { return .infinity }
        if nan { return .nan }
        if m == 0 { return 0 }
        var sum = 0.0, comp = 0.0
        for v in vs {
            let n = abs(v) / m
            let s = n * n - comp
            let p = sum + s
            comp = (p - sum) - s
            sum = p
        }
        return sum.squareRoot() * m
    }

    // Math.round（0.5 は大きい方へ）
    @inline(__always) static func round(_ x: Double) -> Double {
        if !x.isFinite { return x }
        var r = x.rounded(.up)
        if r - 0.5 > x { r -= 1 }
        return r
    }

    @inline(__always) static func max(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a > b { return a }
        if b > a { return b }
        return a == 0 && b == 0 ? (a.sign == .plus ? a : b) : a
    }

    @inline(__always) static func min(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a < b { return a }
        if b < a { return b }
        return a == 0 && b == 0 ? (a.sign == .minus ? a : b) : a
    }

    @inline(__always) static func sign(_ x: Double) -> Double { x > 0 ? 1 : x < 0 ? -1 : x }
}

// ---- キューブの形（src/cube/model.ts） ----
private let NORMAL: [[Int]] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]
private let ROWDIR: [[Int]] = [[0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0]]
private let COLDIR: [[Int]] = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]]
private let ROTATION_X = [1, 0, 0, 0, 0, 1, 0, -1, 0] // R の回転（src/cube/model.ts の FACE_TURN）
private let ROTATION_Y = [0, 0, -1, 0, 1, 0, 1, 0, 0] // U
private let ROTATION_Z = [0, 1, 0, -1, 0, 0, 0, 0, 1] // F

private func faceletPos(_ index: Int) -> [Int] {
    let f = index / 9, row = (index % 9) / 3, col = index % 3
    return (0..<3).map { NORMAL[f][$0] + ROWDIR[f][$0] * (row - 1) + COLDIR[f][$0] * (col - 1) }
}

private func faceletAt(_ pos: [Int], _ n: [Int]) -> Int {
    for i in 0..<54 where faceletPos(i) == pos && NORMAL[i / 9] == n { return i }
    fatalError("no facelet at \(pos) \(n)")
}

private func mulInt(_ a: [Int], _ b: [Int]) -> [Int] {
    var o = [Int](repeating: 0, count: 9)
    for r in 0..<3 { for c in 0..<3 { for k in 0..<3 { o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c] } } }
    return o
}

private func applyInt(_ m: [Int], _ v: [Int]) -> [Int] {
    [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]]
}

/// キューブ固定 → カメラの 24 通りの向き（src/cube/model.ts の ORIENTATIONS と同じ並び）
public let LATTICE_ORIENTATIONS: [[Int]] = {
    var found: [[Int]] = [[1, 0, 0, 0, 1, 0, 0, 0, 1]]
    var seen: Set<[Int]> = [found[0]]
    var i = 0
    while i < found.count {
        for g in [ROTATION_X, ROTATION_Y, ROTATION_Z] {
            let m = mulInt(g, found[i])
            if !seen.contains(m) {
                seen.insert(m)
                found.append(m)
            }
        }
        i += 1
    }
    return found
}()

/// 今のシールの黒い枠の外側の一辺（マスの間隔 = 1）
public let MARKER_SIDE = 0.84 * 0.84
private func kindOfCell(_ cell: Int) -> Int { cell == 4 ? 2 : cell % 2 == 1 ? 1 : 0 }
/// 0 = 角・1 = 辺・2 = センター
public func markerKind(_ id: Int) -> Int { kindOfCell(((id % 9) + 9) % 9) }

// マス: 真ん中 c・法線 n・マーカーの四隅（向き r ごと）・種類・キュービーの位置
struct LatticeSlot {
    let c: [Double]
    let n: [Double]
    let corners: [[[Double]]]
    let kind: Int
    let pos: [Int]
}

let SLOTS: [LatticeSlot] = (0..<54).map { f in
    let pos = faceletPos(f)
    let face = f / 9
    let n = NORMAL[face]
    let c = (0..<3).map { Double(pos[$0]) + 0.5 * Double(n[$0]) }
    let col = COLDIR[face], row = ROWDIR[face]
    let h = MARKER_SIDE / 2
    let at = { (a: Int, b: Int) -> [Double] in (0..<3).map { c[$0] + h * Double(a * col[$0] + b * row[$0]) } }
    let base = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]
    return LatticeSlot(c: c, n: n.map(Double.init), corners: (0..<4).map { r in (0..<4).map { base[($0 + r) % 4] } }, kind: kindOfCell(f % 9), pos: pos)
}

// MAP[o][s]: 格子のマス s を向き o でカメラから見たマス（デコーダのカメラフレームの facelet 番号）
let CAMERA_SLOTS: [[Int]] = LATTICE_ORIENTATIONS.map { Q in SLOTS.map { faceletAt(applyInt(Q, $0.pos), applyInt(Q, $0.n.map { Int($0) })) } }

// ---- 行列（src/track/shape/fit.ts） ----
@inline(__always) func mulRR(_ a: [Double], _ b: [Double]) -> [Double] {
    var o = [Double](repeating: 0, count: 9)
    for r in 0..<3 { for c in 0..<3 { o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] } }
    return o
}

@inline(__always) func mulRV(_ R: [Double], _ v: [Double]) -> [Double] {
    [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]]
}

@inline(__always) func cross(_ a: [Double], _ b: [Double]) -> [Double] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

func expRot(_ w: [Double]) -> [Double] {
    let th = JSMath.hypot3(w[0], w[1], w[2])
    if th < 1e-12 { return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1] }
    let x = w[0] / th, y = w[1] / th, z = w[2] / th
    let c = FdLibm.cos(th)
    let s = FdLibm.sin(th)
    let v = 1 - c
    return [c + x * x * v, x * y * v - z * s, x * z * v + y * s, y * x * v + z * s, c + y * y * v, y * z * v - x * s, z * x * v - y * s, z * y * v + x * s, c + z * z * v]
}

func orthonormal(_ R: [Double]) -> [Double] {
    let a = [R[0], R[3], R[6]]
    let b = [R[1], R[4], R[7]]
    let na = JSMath.hypot3(a[0], a[1], a[2])
    let x = a.map { $0 / na }
    let d = x[0] * b[0] + x[1] * b[1] + x[2] * b[2]
    let y0 = (0..<3).map { b[$0] - d * x[$0] }
    let ny = JSMath.hypot3(y0[0], y0[1], y0[2])
    let y = y0.map { $0 / ny }
    let z = cross(x, y)
    return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]
}

private func rotDeg(_ A: [Double], _ B: [Double]) -> Double {
    var tr = 0.0
    for k in 0..<9 { tr += A[k] * B[k] }
    return (FdLibm.acos(JSMath.max(-1, JSMath.min(1, (tr - 1) / 2))) * 180) / Double.pi
}
private func transpose(_ R: [Double]) -> [Double] { [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]] }

private func logRot(_ R: [Double]) -> [Double] {
    let cs = JSMath.min(1, JSMath.max(-1, (R[0] + R[4] + R[8] - 1) / 2))
    let th = FdLibm.acos(cs)
    if th < 1e-9 { return [0, 0, 0] }
    let k = th / (2 * FdLibm.sin(th))
    return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k]
}

// ---- 格子を写す ----
// マスの形を平たい表に（毎回の配列の取り出しをなくす。値は SLOTS と同じ）
final class LatticeGeo {
    static let shared = LatticeGeo()
    let c = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 3)
    let n = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 3)
    let corners = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 4 * 4 * 3) // ((s*4 + r)*4 + k)*3 + i
    let pos = UnsafeMutablePointer<Int>.allocate(capacity: 54 * 3)
    let kind = UnsafeMutablePointer<Int>.allocate(capacity: 54)
    // マスの番号の一覧（小さい順）: 0 = 全部・1 + 軸 * 3 + (層 + 1) = その層のマス
    let list = UnsafeMutablePointer<UnsafeMutableBufferPointer<Int>>.allocate(capacity: 10)
    private init() {
        for set in 0..<10 {
            let slots = (0..<54).filter { set == 0 || SLOTS[$0].pos[(set - 1) / 3] == (set - 1) % 3 - 1 }
            let b = UnsafeMutableBufferPointer<Int>.allocate(capacity: slots.count)
            _ = b.initialize(from: slots)
            list[set] = b
        }
        for s in 0..<54 {
            let sl = SLOTS[s]
            kind[s] = sl.kind
            for i in 0..<3 {
                c[s * 3 + i] = sl.c[i]
                n[s * 3 + i] = sl.n[i]
                pos[s * 3 + i] = sl.pos[i]
            }
            for r in 0..<4 { for k in 0..<4 { for i in 0..<3 { corners[((s * 4 + r) * 4 + k) * 3 + i] = sl.corners[r][k][i] } } }
        }
    }
}

/// 姿勢（LatticePose と同じ値。計算の間、配列を作らないための形）
struct Rigid {
    var r0, r1, r2, r3, r4, r5, r6, r7, r8: Double
    var t0, t1, t2: Double

    init(_ p: LatticePose) {
        (r0, r1, r2) = (p.R[0], p.R[1], p.R[2])
        (r3, r4, r5) = (p.R[3], p.R[4], p.R[5])
        (r6, r7, r8) = (p.R[6], p.R[7], p.R[8])
        (t0, t1, t2) = (p.t[0], p.t[1], p.t[2])
    }

    var pose: LatticePose { LatticePose(R: [r0, r1, r2, r3, r4, r5, r6, r7, r8], t: [t0, t1, t2]) }

    /// orthonormal(mulRR(expRot(w), R)) と t + v（配列の版と同じ順番の計算）
    mutating func move(_ w0: Double, _ w1: Double, _ w2: Double, _ v0: Double, _ v1: Double, _ v2: Double) {
        let e0, e1, e2, e3, e4, e5, e6, e7, e8: Double
        let th = JSMath.hypot3(w0, w1, w2)
        if th < 1e-12 {
            (e0, e1, e2) = (1, -w2, w1)
            (e3, e4, e5) = (w2, 1, -w0)
            (e6, e7, e8) = (-w1, w0, 1)
        } else {
            let x = w0 / th, y = w1 / th, z = w2 / th
            let c = FdLibm.cos(th)
            let s = FdLibm.sin(th)
            let v = 1 - c
            e0 = c + x * x * v
            e1 = x * y * v - z * s
            e2 = x * z * v + y * s
            e3 = y * x * v + z * s
            e4 = c + y * y * v
            e5 = y * z * v - x * s
            e6 = z * x * v - y * s
            e7 = z * y * v + x * s
            e8 = c + z * z * v
        }
        let a0 = e0 * r0 + e1 * r3 + e2 * r6
        let a1 = e3 * r0 + e4 * r3 + e5 * r6
        let a2 = e6 * r0 + e7 * r3 + e8 * r6
        let b0 = e0 * r1 + e1 * r4 + e2 * r7
        let b1 = e3 * r1 + e4 * r4 + e5 * r7
        let b2 = e6 * r1 + e7 * r4 + e8 * r7
        let na = JSMath.hypot3(a0, a1, a2)
        let x0 = a0 / na, x1 = a1 / na, x2 = a2 / na
        let d = x0 * b0 + x1 * b1 + x2 * b2
        let q0 = b0 - d * x0, q1 = b1 - d * x1, q2 = b2 - d * x2
        let ny = JSMath.hypot3(q0, q1, q2)
        let y0 = q0 / ny, y1 = q1 / ny, y2 = q2 / ny
        (r0, r3, r6) = (x0, x1, x2)
        (r1, r4, r7) = (y0, y1, y2)
        r2 = x1 * y2 - x2 * y1
        r5 = x2 * y0 - x0 * y2
        r8 = x0 * y1 - x1 * y0
        t0 += v0
        t1 += v1
        t2 += v2
    }
}

// rotateAxis と同じ計算（軸のまわりに右手）
@inline(__always) private func rot3(_ axis: Int, _ cs: Double, _ sn: Double, _ v0: inout Double, _ v1: inout Double, _ v2: inout Double) {
    if axis == 0 {
        let a = cs * v1 - sn * v2, b = sn * v1 + cs * v2
        v1 = a
        v2 = b
    } else if axis == 1 {
        let a = cs * v0 + sn * v2, b = -sn * v0 + cs * v2
        v0 = a
        v2 = b
    } else {
        let a = cs * v0 - sn * v1, b = sn * v0 + cs * v1
        v0 = a
        v1 = b
    }
}

/// マスを画像に写したもの（54 マス × 真ん中と四隅の 5 点）。四隅は、マーカーの近くのマスで使うときに初めて写す
final class SlotProj {
    let ok = UnsafeMutablePointer<UInt8>.allocate(capacity: 54) // 0 = 見えない・1 = 見える（四隅はまだ）・2 = 四隅も写した
    let free = UnsafeMutablePointer<UInt8>.allocate(capacity: 54)
    let p = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 10) // 真ん中 u,v・四隅 u,v
    // 最後の project で写したうちの見えるマスの番号（小さい順）: seen[種類 * 54 …]（種類 3 = 全部）
    let seen = UnsafeMutablePointer<Int>.allocate(capacity: 4 * 54)
    let seenN = UnsafeMutablePointer<Int>.allocate(capacity: 4)
    private var g = Rigid(LatticePose(R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0]))
    private var f = 0.0, cx = 0.0, cy = 0.0
    private var axis = -1, cs = 1.0, sn = 0.0
    init() {
        ok.initialize(repeating: 0, count: 54)
        free.initialize(repeating: 0, count: 54)
        p.initialize(repeating: 0, count: 54 * 10)
        seenN.initialize(repeating: 0, count: 4)
    }
    deinit {
        ok.deallocate()
        free.deallocate()
        p.deallocate()
        seen.deallocate()
        seenN.deallocate()
    }

    /// layerOnly: 回っている層のマスだけ写す。cs・sn: 層の角度の cos・sin
    func project(_ cam: LatticeCamera, _ pose: Rigid, _ axis: Int, _ layer: Int, _ cs: Double, _ sn: Double, layerOnly: Bool = false) {
        let geo = LatticeGeo.shared
        g = pose
        f = cam.f
        cx = cam.cx
        cy = cam.cy
        self.axis = axis
        self.cs = cs
        self.sn = sn
        let f = cam.f, cx = cam.cx, cy = cam.cy
        // どのマスの点も格子の真ん中から 2.44 より近い。奥行きがそれより十分あれば、カメラに近すぎる（z < 0.5）点はない
        let far = pose.t2 > 3.2
        let count = seenN
        count.update(repeating: 0, count: 4)
        for s in geo.list[layerOnly ? 2 + axis * 3 + layer : 0] {
            let free = axis >= 0 && geo.pos[s * 3 + axis] == layer
            self.free[s] = free ? 1 : 0
            ok[s] = 0
            var c0 = geo.c[s * 3], c1 = geo.c[s * 3 + 1], c2 = geo.c[s * 3 + 2]
            var m0 = geo.n[s * 3], m1 = geo.n[s * 3 + 1], m2 = geo.n[s * 3 + 2]
            if free {
                rot3(axis, cs, sn, &c0, &c1, &c2)
                rot3(axis, cs, sn, &m0, &m1, &m2)
            }
            let q0 = pose.r0 * c0 + pose.r1 * c1 + pose.r2 * c2
            let q1 = pose.r3 * c0 + pose.r4 * c1 + pose.r5 * c2
            let q2 = pose.r6 * c0 + pose.r7 * c1 + pose.r8 * c2
            let p0 = q0 + pose.t0, p1 = q1 + pose.t1, p2 = q2 + pose.t2
            let n0 = pose.r0 * m0 + pose.r1 * m1 + pose.r2 * m2
            let n1 = pose.r3 * m0 + pose.r4 * m1 + pose.r5 * m2
            let n2 = pose.r6 * m0 + pose.r7 * m1 + pose.r8 * m2
            let dot = n0 * p0 + n1 * p1 + n2 * p2
            // 向き −dot / |p| が 0.05 より小さいマスは見えない。割り算と平方根は重いので、2 乗どうしで比べて際どいときだけ元の式で決める
            if dot > 0 && dot < .infinity { continue }
            let d2 = dot * dot, lim = 0.0025 * (p0 * p0 + p1 * p1 + p2 * p2)
            if d2 < lim * (1 - 1e-9) { continue }
            if !(d2 > lim * (1 + 1e-9)), -dot / JSMath.hypot3(p0, p1, p2) < 0.05 { continue }
            if p2 < 0.5 { continue }
            let uv = (f * SIMD2(p0, p1)) / p2
            p[s * 10] = cx + uv.x
            p[s * 10 + 1] = cy + uv.y
            if far { ok[s] = 1 } else if corners(s) { ok[s] = 2 } else { continue }
            let kind = geo.kind[s]
            seen[kind * 54 + count[kind]] = s
            count[kind] += 1
            seen[3 * 54 + count[3]] = s
            count[3] += 1
        }
    }

    /// マスの四隅を写す（どれかがカメラに近すぎれば false）
    @inline(__always) func corners(_ s: Int) -> Bool {
        let q = LatticeGeo.shared.corners + s * 48
        let o = p + s * 10 + 2
        let free = self.free[s] != 0
        for k in 0..<4 {
            var x0 = q[k * 3], x1 = q[k * 3 + 1], x2 = q[k * 3 + 2]
            if free { rot3(axis, cs, sn, &x0, &x1, &x2) }
            let q0 = g.r0 * x0 + g.r1 * x1 + g.r2 * x2
            let q1 = g.r3 * x0 + g.r4 * x1 + g.r5 * x2
            let z = g.r6 * x0 + g.r7 * x1 + g.r8 * x2 + g.t2
            if z < 0.5 { return false }
            let uv = (f * SIMD2(q0 + g.t0, q1 + g.t1)) / z
            o[2 * k] = cx + uv.x
            o[2 * k + 1] = cy + uv.y
        }
        return true
    }
}

struct LatticeMatch {
    var obs: Int
    var slot: Int
    var rot: Int
    var key: Double // ずれ² / 許すずれ²
    var free: Bool

    // ずれの小さい順。同じなら観測・マスの番号の順（JS の安定な sort と同じ並び）
    @inline(__always) func before(_ b: LatticeMatch) -> Bool {
        key < b.key || (key == b.key && (obs < b.obs || (obs == b.obs && slot < b.slot)))
    }
}

/// 当てた候補の並び（使い回す）
final class MatchList {
    private(set) var p = UnsafeMutablePointer<LatticeMatch>.allocate(capacity: 256)
    private var cap = 256
    var n = 0
    deinit { p.deallocate() }
    func reserve(_ c: Int) {
        if c <= cap { return }
        p.deallocate()
        cap = c * 2
        p = UnsafeMutablePointer<LatticeMatch>.allocate(capacity: cap)
        n = 0
    }
    /// 数十個なので挿入で並べる
    func sort() {
        let p = self.p
        for i in Swift.stride(from: 1, to: n, by: 1) {
            let x = p[i]
            var j = i
            while j > 0 && x.before(p[j - 1]) {
                p[j] = p[j - 1]
                j -= 1
            }
            p[j] = x
        }
    }
}

struct LatticeCost {
    var cost: Double
    var matches: [LatticeMatch]
    var inliers: Int
    var quadHits: Int
    var freeHits: Int
    var bodyHits: Int
}

@inline(__always) private func sq(_ x: Double) -> Double { x * x }

/// 当てはめの作業場（フレームごとに配列を作り直さない）と、そのフレームの観測
final class LatticeWork {
    let proj = SlotProj()
    let base = SlotProj() // 探し始めの姿勢で、どの層も回っていないとき
    let scan = SlotProj()
    let cand = MatchList()
    let hits = MatchList() // 決まった組
    private let baseCand = MatchList() // base の候補（並べた後）
    private let still = MatchList() // baseCand のうち、回っている層でないマスのもの
    // 観測: マーカー nm 個・四角 nq 個。obs[i * 12]: 真ん中 x,y・辺・許すずれ・四隅
    private(set) var nm = 0
    private(set) var nq = 0
    private(set) var obs = UnsafeMutablePointer<Double>.allocate(capacity: 64 * 12)
    private var kind = UnsafeMutablePointer<Int>.allocate(capacity: 64)
    private var usedObs = UnsafeMutablePointer<Int>.allocate(capacity: 64) // 使った回の番号 stamp と同じなら使った
    private let usedSlot = UnsafeMutablePointer<Int>.allocate(capacity: 54)
    private var stamp = 0
    private var cap = 64
    private var o = FitOptions()
    let M = UnsafeMutablePointer<Double>.allocate(capacity: 7 * 8)
    let d = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    init() {
        usedObs.initialize(repeating: 0, count: 64)
        usedSlot.initialize(repeating: 0, count: 54)
        M.initialize(repeating: 0, count: 56)
        d.initialize(repeating: 0, count: 7)
    }
    deinit {
        obs.deallocate()
        kind.deallocate()
        usedObs.deallocate()
        usedSlot.deallocate()
        M.deallocate()
        d.deallocate()
    }

    /// このフレームの観測を入れる（ほかの計算の前に 1 回）
    func load(_ markers: [LatticeMarker], _ quads: [LatticeQuad], _ o: FitOptions) {
        self.o = o
        nm = markers.count
        nq = quads.count
        let n = nm + nq
        if n > cap {
            obs.deallocate()
            kind.deallocate()
            usedObs.deallocate()
            cap = n * 2
            obs = UnsafeMutablePointer<Double>.allocate(capacity: cap * 12)
            kind = UnsafeMutablePointer<Int>.allocate(capacity: cap)
            usedObs = UnsafeMutablePointer<Int>.allocate(capacity: cap)
            usedObs.initialize(repeating: 0, count: cap)
        }
        for l in [cand, hits, baseCand, still] { l.reserve(n * 54) }
        for i in 0..<n {
            let c = i < nm ? markers[i].corners : quads[i - nm].corners
            let side = i < nm ? markers[i].side : quads[i - nm].side
            let v = obs + i * 12
            if i < nm {
                v[0] = (c[0] + c[4]) / 2
                v[1] = (c[1] + c[5]) / 2
                kind[i] = markerKind(markers[i].id)
            } else {
                v[0] = (c[0] + c[2] + c[4] + c[6]) / 4
                v[1] = (c[1] + c[3] + c[5] + c[7]) / 4
                kind[i] = 3
            }
            v[2] = side
            v[3] = JSMath.max(o.tolMin, o.tol * side)
            for k in 0..<8 { v[4 + k] = c[k] }
        }
    }

    // P の見えるマスに合いそうな観測を out に並べる（ずれの小さい順）
    private func collect(_ P: SlotProj, _ wide: Double, _ out: MatchList) {
        let seenN = P.seenN
        let pp = P.p, ok = P.ok, free = P.free, res = out.p
        var n = 0
        for i in 0..<nm {
            let v = obs + i * 12
            let mx = v[0], my = v[1], mc = v + 4
            let tol = v[3] * wide
            let tol2 = tol * tol
            let lim = sq(v[2] * 1.5 + tol)
            let list = P.seen + kind[i] * 54
            for q in 0..<seenN[kind[i]] {
                let s = list[q]
                let b = pp + s * 10
                if sq(b[0] - mx) + sq(b[1] - my) > lim { continue }
                if ok[s] == 1 {
                    _ = P.corners(s)
                    ok[s] = 2
                }
                // 四隅のずれ² の合計がいちばん小さい向き。許すずれ（4 tol²）か今までの最小に届いた向きは途中でやめる
                var bd = tol2 * 4
                var br = -1
                for r in 0..<4 {
                    var d = 0.0
                    for k in 0..<4 {
                        let j = 2 + 2 * ((k &+ r) & 3)
                        d += sq(b[j] - mc[2 * k]) + sq(b[j + 1] - mc[2 * k + 1])
                        if d >= bd { break }
                    }
                    if d < bd {
                        bd = d
                        br = r
                    }
                }
                if br >= 0 {
                    res[n] = LatticeMatch(obs: i, slot: s, rot: br, key: bd / 4 / tol2, free: free[s] != 0)
                    n += 1
                }
            }
        }
        let list = P.seen + 3 * 54
        for i in nm..<(nm + nq) {
            let v = obs + i * 12
            let tol = v[3] * wide
            let tol2 = tol * tol
            for q in 0..<seenN[3] {
                let s = list[q]
                let d = sq(pp[s * 10] - v[0]) + sq(pp[s * 10 + 1] - v[1])
                if d < tol2 {
                    res[n] = LatticeMatch(obs: i, slot: s, rot: 0, key: d / tol2, free: free[s] != 0)
                    n += 1
                }
            }
        }
        out.n = n
        out.sort()
    }

    // 同じマス・同じ観測は 1 回だけ使う
    @inline(__always) private func take(_ m: LatticeMatch) -> Bool {
        if usedObs[m.obs] == stamp || usedSlot[m.slot] == stamp { return false }
        usedObs[m.obs] = stamp
        usedSlot[m.slot] = stamp
        return true
    }

    /// 写したマスに観測を当てる（hits に、ずれの小さい順）
    func match(_ P: SlotProj, _ wide: Double) {
        collect(P, wide, cand)
        stamp += 1
        var n = 0
        for i in 0..<cand.n where take(cand.p[i]) {
            hits.p[n] = cand.p[i]
            n += 1
        }
        hits.n = n
    }

    @inline(__always) private func add(_ m: LatticeMatch, _ cost: inout Double) {
        if m.obs < nm { cost += m.key - 1 } else { cost -= o.quadWeight * (1 - m.key) }
    }

    func cost(_ cam: LatticeCamera, _ pose: Rigid, _ turn: LatticeTurn?) -> LatticeCost {
        proj.project(cam, pose, turn)
        match(proj, 1)
        var c = LatticeCost(cost: Double(nm), matches: Array(UnsafeBufferPointer(start: hits.p, count: hits.n)), inliers: 0, quadHits: 0, freeHits: 0, bodyHits: 0)
        for m in c.matches {
            add(m, &c.cost)
            if m.obs < nm { c.inliers += 1 } else { c.quadHits += 1 }
            if m.free { c.freeHits += 1 }
        }
        c.bodyHits = c.matches.count - c.freeHits
        return c
    }

    /// 探し始めの姿勢（scanTurn の前に、姿勢ごとに 1 回）。回っていないマスの候補は、どの層のどの角度でも同じなので使い回す
    func prepareScan(_ cam: LatticeCamera, _ pose: Rigid) {
        base.project(cam, pose, nil)
        collect(base, 1, baseCand)
    }

    /// 層の角度を around ± span で step ごとに試し、いちばん合う角度
    func scanTurn(_ cam: LatticeCamera, _ pose: Rigid, _ axis: Int, _ layer: Int, _ around: Double, _ span: Double, _ step: Double) -> Double {
        let geo = LatticeGeo.shared
        var ns = 0
        for i in 0..<baseCand.n where geo.pos[baseCand.p[i].slot * 3 + axis] != layer {
            still.p[ns] = baseCand.p[i]
            ns += 1
        }
        let S = still.p, F = cand.p
        var best = around
        var bc = Double.infinity
        var a = around - span
        while a <= around + span + 1e-9 {
            scan.project(cam, pose, axis, layer, FdLibm.cos(a), FdLibm.sin(a), layerOnly: true)
            collect(scan, 1, cand)
            // 2 つの並びを合わせながら決める
            stamp += 1
            var c = Double(nm)
            var i = 0, j = 0
            let nf = cand.n
            while i < ns || j < nf {
                let m: LatticeMatch
                if j >= nf || (i < ns && S[i].before(F[j])) {
                    m = S[i]
                    i += 1
                } else {
                    m = F[j]
                    j += 1
                }
                if take(m) { add(m, &c) }
            }
            if c < bc - 1e-9 || (abs(c - bc) < 1e-9 && abs(a - around) < abs(best - around)) {
                bc = c
                best = a
            }
            a += step
        }
        return best
    }
}

extension SlotProj {
    func project(_ cam: LatticeCamera, _ pose: Rigid, _ turn: LatticeTurn?) {
        if let tr = turn { project(cam, pose, tr.axis, tr.layer, FdLibm.cos(tr.angle), FdLibm.sin(tr.angle)) } else { project(cam, pose, -1, 0, 1, 0) }
    }
}

private let WIDEN: [Double] = [3, 2, 1.5]

/// 姿勢と層の角度を合わせる（当てるマスを毎回決め直すガウス・ニュートン）
func refineLattice(_ cam: LatticeCamera, _ pose0: Rigid, _ turn0: LatticeTurn?, _ o: FitOptions, _ w: LatticeWork) -> (pose: Rigid, turn: LatticeTurn?) {
    let geo = LatticeGeo.shared
    var g = pose0
    var turn = turn0
    let np = turn != nil ? 7 : 6
    let f = cam.f, cx = cam.cx, cy = cam.cy
    let axis = turn?.axis ?? -1
    let e0: Double = axis == 0 ? 1 : 0
    let e1: Double = axis == 1 ? 1 : 0
    let e2: Double = axis == 2 ? 1 : 0
    let M = w.M, d = w.d
    for it in 0..<o.iterations {
        let wide = it < 3 ? WIDEN[it] : 1
        let cs = turn != nil ? FdLibm.cos(turn!.angle) : 1
        let sn = turn != nil ? FdLibm.sin(turn!.angle) : 0
        w.proj.project(cam, g, axis, turn?.layer ?? 0, cs, sn)
        w.match(w.proj, wide)
        if w.hits.n == 0 { break }
        // 正規方程式（上の三角だけ）。点の左右・上下のずれ ru・rv の、傾き 3・場所 3・層の角度 1 についての傾き ju・jv のうち、
        // いつも 0 の所（ju[4]・jv[3]）は掛けずに飛ばす
        var b0 = 0.0, b1 = 0.0, b2 = 0.0, b3 = 0.0, b4 = 0.0, b5 = 0.0, b6 = 0.0
        var a00 = 0.0, a01 = 0.0, a02 = 0.0, a03 = 0.0, a04 = 0.0, a05 = 0.0, a06 = 0.0
        var a11 = 0.0, a12 = 0.0, a13 = 0.0, a14 = 0.0, a15 = 0.0, a16 = 0.0
        var a22 = 0.0, a23 = 0.0, a24 = 0.0, a25 = 0.0, a26 = 0.0
        var a33 = 0.0, a35 = 0.0, a36 = 0.0, a44 = 0.0, a45 = 0.0, a46 = 0.0, a55 = 0.0, a56 = 0.0, a66 = 0.0
        for i in 0..<w.hits.n {
            let m = w.hits.p[i]
            let ob = w.obs + m.obs * 12
            let isMarker = m.obs < w.nm
            let X = isMarker ? geo.corners + (m.slot * 4 + m.rot) * 12 : geo.c + m.slot * 3
            let uv = isMarker ? ob + 4 : ob
            let wt = isMarker ? 1 : 4 * o.quadWeight
            for k in 0..<(isMarker ? 4 : 1) {
                var x0 = X[k * 3], x1 = X[k * 3 + 1], x2 = X[k * 3 + 2]
                if m.free { rot3(axis, cs, sn, &x0, &x1, &x2) }
                let p0 = g.r0 * x0 + g.r1 * x1 + g.r2 * x2
                let p1 = g.r3 * x0 + g.r4 * x1 + g.r5 * x2
                let p2 = g.r6 * x0 + g.r7 * x1 + g.r8 * x2
                let pc0 = p0 + g.t0
                let pc1 = p1 + g.t1
                let z = p2 + g.t2
                if z < 0.5 { continue }
                let q = (f * SIMD2(pc0, pc1)) / z
                let ru = uv[2 * k] - (cx + q.x)
                let rv = uv[2 * k + 1] - (cy + q.y)
                let s = f / z
                let w = (-f * SIMD2(pc0, pc1)) / (z * z)
                let u5 = w.x, v5 = w.y
                let u0 = u5 * p1, v0 = v5 * p1 - s * p2
                let u1 = s * p2 - u5 * p0, v1 = -(v5 * p0)
                let u2 = -(s * p1), v2 = s * p0
                b0 += wt * (u0 * ru + v0 * rv)
                b1 += wt * (u1 * ru + v1 * rv)
                b2 += wt * (u2 * ru + v2 * rv)
                b3 += wt * (s * ru)
                b4 += wt * (s * rv)
                b5 += wt * (u5 * ru + v5 * rv)
                a00 += wt * (u0 * u0 + v0 * v0)
                a01 += wt * (u0 * u1 + v0 * v1)
                a02 += wt * (u0 * u2 + v0 * v2)
                a03 += wt * (u0 * s)
                a04 += wt * (v0 * s)
                a05 += wt * (u0 * u5 + v0 * v5)
                a11 += wt * (u1 * u1 + v1 * v1)
                a12 += wt * (u1 * u2 + v1 * v2)
                a13 += wt * (u1 * s)
                a14 += wt * (v1 * s)
                a15 += wt * (u1 * u5 + v1 * v5)
                a22 += wt * (u2 * u2 + v2 * v2)
                a23 += wt * (u2 * s)
                a24 += wt * (v2 * s)
                a25 += wt * (u2 * u5 + v2 * v5)
                a33 += wt * (s * s)
                a35 += wt * (s * u5)
                a44 += wt * (s * s)
                a45 += wt * (s * v5)
                a55 += wt * (u5 * u5 + v5 * v5)
                if m.free {
                    let k0 = e1 * x2 - e2 * x1
                    let k1 = e2 * x0 - e0 * x2
                    let k2 = e0 * x1 - e1 * x0
                    let c0 = g.r0 * k0 + g.r1 * k1 + g.r2 * k2
                    let c1 = g.r3 * k0 + g.r4 * k1 + g.r5 * k2
                    let c2 = g.r6 * k0 + g.r7 * k1 + g.r8 * k2
                    let u6 = s * c0 + u5 * c2, v6 = s * c1 + v5 * c2
                    b6 += wt * (u6 * ru + v6 * rv)
                    a06 += wt * (u0 * u6 + v0 * v6)
                    a16 += wt * (u1 * u6 + v1 * v6)
                    a26 += wt * (u2 * u6 + v2 * v6)
                    a36 += wt * (s * u6)
                    a46 += wt * (s * v6)
                    a56 += wt * (u5 * u6 + v5 * v6)
                    a66 += wt * (u6 * u6 + v6 * v6)
                }
            }
        }
        @inline(__always) func row(_ i: Int, _ x0: Double, _ x1: Double, _ x2: Double, _ x3: Double, _ x4: Double, _ x5: Double, _ x6: Double, _ b: Double) {
            let r = M + i * 8
            r[0] = x0
            r[1] = x1
            r[2] = x2
            r[3] = x3
            r[4] = x4
            r[5] = x5
            r[6] = x6
            r[np] = b
            r[i] = r[i] * 1.0001 + 1e-6
        }
        row(0, a00, a01, a02, a03, a04, a05, a06, b0)
        row(1, a01, a11, a12, a13, a14, a15, a16, b1)
        row(2, a02, a12, a22, a23, a24, a25, a26, b2)
        row(3, a03, a13, a23, a33, 0, a35, a36, b3)
        row(4, a04, a14, a24, 0, a44, a45, a46, b4)
        row(5, a05, a15, a25, a35, a45, a55, a56, b5)
        if np == 7 { row(6, a06, a16, a26, a36, a46, a56, a66, b6) }
        if !solveFlat(M, np, d) { break }
        g.move(d[0], d[1], d[2], d[3], d[4], d[5])
        if turn != nil { turn!.angle += d[6] }
        if wide == 1 && JSMath.hypot(UnsafeBufferPointer(start: d, count: np)) < 1e-4 { break }
    }
    return (g, turn)
}

/// 連立方程式（n × n と右辺を 1 行 8 個ずつ並べた M。書きつぶす）。解けなければ false
private func solveFlat(_ M: UnsafeMutablePointer<Double>, _ n: Int, _ out: UnsafeMutablePointer<Double>) -> Bool {
    // 行を入れ替える代わりに行の番号を入れ替える（値は同じ）
    var row = SIMD8<Int>(0, 8, 16, 24, 32, 40, 48, 56)
    for c in 0..<n {
        var p = c
        for r in Swift.stride(from: c + 1, to: n, by: 1) where abs(M[row[r] + c]) > abs(M[row[p] + c]) { p = r }
        if abs(M[row[p] + c]) < 1e-12 { return false }
        let rp = row[p]
        row[p] = row[c]
        row[c] = rp
        let R = M + rp
        for r in 0..<n where r != c {
            let Q = M + row[r]
            let k = Q[c] / R[c]
            // 消した列（c まで）はもう読まない
            for j in (c + 1)...n { Q[j] -= k * R[j] }
        }
    }
    for i in 0..<n { out[i] = M[row[i] + n] / M[row[i] + i] }
    return true
}

func solveLin(_ A: [[Double]], _ b: [Double]) -> [Double]? {
    let n = b.count
    let w = n + 1
    // 行を入れ替える代わりに行の番号を入れ替える（値は同じ）
    var M = [Double](repeating: 0, count: n * w)
    var row = [Int](repeating: 0, count: n)
    for i in 0..<n {
        for j in 0..<n { M[i * w + j] = A[i][j] }
        M[i * w + n] = b[i]
        row[i] = i * w
    }
    return M.withUnsafeMutableBufferPointer { M -> [Double]? in
        for c in 0..<n {
            var p = c
            var r = c + 1
            while r < n {
                if abs(M[row[r] + c]) > abs(M[row[p] + c]) { p = r }
                r += 1
            }
            if abs(M[row[p] + c]) < 1e-12 { return nil }
            row.swapAt(c, p)
            let rc = row[c]
            for r in 0..<n {
                if r == c { continue }
                let rr = row[r]
                let k = M[rr + c] / M[rc + c]
                for j in c...n { M[rr + j] -= k * M[rc + j] }
            }
        }
        return (0..<n).map { M[row[$0] + n] / M[row[$0] + $0] }
    }
}

private let ANCHOR = [18, 19, 22] // 正面の左上（角）・上の辺・センター

func posesFromMarker(_ cam: LatticeCamera, _ m: LatticeMarker) -> [LatticePose] {
    var out: [LatticePose] = []
    let sl = SLOTS[ANCHOR[markerKind(m.id)]]
    for r in 0..<4 {
        if let p = planePose(cam, sl.corners[r], m.corners) { out.append(p) }
    }
    return out
}

func planePose(_ cam: LatticeCamera, _ X: [[Double]], _ uv: [Double]) -> LatticePose? {
    let c = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2]
    let ux = [X[1][0] - X[0][0], X[1][1] - X[0][1], X[1][2] - X[0][2]]
    let vx = [X[3][0] - X[0][0], X[3][1] - X[0][1], X[3][2] - X[0][2]]
    let h = JSMath.hypot3(ux[0], ux[1], ux[2])
    let U = ux.map { $0 / h }
    let V = vx.map { $0 / h }
    let src: [[Double]] = [[-h / 2, -h / 2], [h / 2, -h / 2], [h / 2, h / 2], [-h / 2, h / 2]]
    var dst: [[Double]] = []
    for k in 0..<4 {
        let du: Double = (uv[2 * k] - cam.cx) / cam.f
        let dv: Double = (uv[2 * k + 1] - cam.cy) / cam.f
        dst.append([du, dv])
    }
    var Am: [[Double]] = []
    var bm: [Double] = []
    for k in 0..<4 {
        let x = src[k][0], y = src[k][1]
        let u = dst[k][0], v = dst[k][1]
        Am.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        bm.append(u)
        Am.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        bm.append(v)
    }
    guard let hh = solveLin(Am, bm) else { return nil }
    let H = hh + [1]
    let h1 = [H[0], H[3], H[6]]
    let h2 = [H[1], H[4], H[7]]
    let h3 = [H[2], H[5], H[8]]
    var lam = 2 / (JSMath.hypot3(h1[0], h1[1], h1[2]) + JSMath.hypot3(h2[0], h2[1], h2[2]))
    if h3[2] * lam < 0 { lam = -lam }
    let r1 = h1.map { $0 * lam }
    let r2 = h2.map { $0 * lam }
    let Rp = orthonormal([r1[0], r2[0], 0, r1[1], r2[1], 0, r1[2], r2[2], 0])
    let tp = [h3[0] * lam, h3[1] * lam, h3[2] * lam]
    let W = cross(U, V)
    let Bt = [U[0], U[1], U[2], V[0], V[1], V[2], W[0], W[1], W[2]]
    let R = mulRR(Rp, Bt)
    let Rc = mulRV(R, c)
    return LatticePose(R: R, t: [tp[0] - Rc[0], tp[1] - Rc[1], tp[2] - Rc[2]])
}

/// 姿勢 → いちばん近い 24 通りの向きの番号（カメラから見たマスは CAMERA_SLOTS[番号]）
func nearestOrientation(_ R: [Double]) -> Int {
    let M = [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]]
    var best = 0
    var bt = -Double.infinity
    for (i, Q) in LATTICE_ORIENTATIONS.enumerated() {
        var tr = 0.0
        for k in 0..<9 { tr += Double(Q[k]) * M[k] }
        if tr > bt {
            bt = tr
            best = i
        }
    }
    return best
}

public struct LatticeOptions {
    public var fit = FitOptions()
    public var freePenalty = 0.3
    public var startPenalty = 0.5
    public var scanStep = Double.pi / 36
    public var minHits = 2.0
    public var lostMs = 400.0
    public var endAngle = (12 * Double.pi) / 180
    public var stopRate = 0.004
    /// 見えているマーカーが 1 つの層にあるとき（外れ 1 枚まで）、体がこれ（度/ms）より速く回ったことになるなら、体は前の向きのまま、
    /// その層が回ったとする候補も比べ、体が速く回ったことになる候補にはペナルティを足す（0 = しない。JS の LatticeOptions.holdBody。
    /// JS の既定は 0 で、Swift の既定は SWIFT_LATTICE）
    public var holdBody = 0.6
    public var holdPenalty = 1.0
    /// 合ったマーカーがこれより少なければ比べない（2〜3 枚だと層の向きが決まらない）
    public var holdMin = 4
    public init() {}
}

public struct LatticeEnded: Equatable {
    public var axis: Int
    public var layer: Int
    public var quarters: Int
    public var start: Double
    public var end: Double
    public var cameraAxis: Double
}

public enum LatticeStatus: Int { case lost = 0, track = 1, coast = 2 }

public struct LatticeOut {
    public var t: Double
    public var status: LatticeStatus = .lost
    public var pose: LatticePose?
    public var turn: LatticeTurn? // 角度は回し始めからの合計
    public var turnStart = Double.nan
    public var inliers = 0
    public var outliers = 0
    public var quadHits = 0
    public var freeHits = 0
    /// カメラから見たマス（デコーダのカメラフレームの facelet 番号）ごとの、そのフレームで読めた ID（-1 = 読めない）
    public var sight: [Int16]?
    public var ended: LatticeEnded?
}

private let HYPS: [(axis: Int, layer: Int)] = [0, 1, 2].flatMap { a in [-1, 0, 1].map { (a, $0) } }
private let QUARTER = Double.pi / 2
@inline(__always) private func wrapQ(_ a: Double) -> Double { a - QUARTER * JSMath.round(a / QUARTER) }

public final class LatticeTracker {
    public private(set) var pose: LatticePose?
    private struct Turn { var axis: Int; var layer: Int; var base: Double; var angle: Double; var start: Double }
    private var turn: Turn?
    private var lastSeen = -Double.infinity
    private var prev: (t: Double, pose: LatticePose, angle: Double)?
    private var lastT = Double.nan
    private var calm: (t: Double, pose: LatticePose)? // holdBody: 体がゆっくりだった最後のフレームの姿勢
    public var cam: LatticeCamera // 焦点距離は外から変えてよい（JS の LatticeReader は 30 フレームに 1 回）
    public let options: LatticeOptions
    let work = LatticeWork()

    public init(cam: LatticeCamera, options: LatticeOptions = LatticeOptions()) {
        self.cam = cam
        self.options = options
    }

    /// 次の step で姿勢を探し直すか（まだない・見失って長い）
    func lost(_ t: Double) -> Bool { pose == nil || t - lastSeen > options.lostMs }

    /// 次の step で姿勢を探し直す
    func forget() { pose = nil }

    /// holdBody: 回っていないとした候補（姿勢 p0・合ったマーカー）の体が速く回ったことになり、合ったマーカーが 1 つの層にあるなら、
    /// 体は前の向きのまま、軸のまわりの回りをその層に移した候補（JS の addHold と同じ計算）
    private func holdCandidate(_ cur: LatticePose, _ p0: LatticePose, _ matches: [LatticeMatch], _ dt: Double,
                               _ markers: [LatticeMarker], _ quads: [LatticeQuad]) -> (pose: LatticePose, turn: LatticeTurn, cost: LatticeCost, same: Bool)? {
        let o = options
        if !(rotDeg(cur.R, p0.R) / dt > o.holdBody) { return nil }
        let hit = matches.filter { $0.obs < markers.count }
        if hit.count < o.holdMin { return nil }
        var base = cur
        if turn == nil, let cm = calm, lastT - cm.t < 150 { base = cm.pose }
        let D = mulRR(transpose(base.R), p0.R)
        for a in 0..<3 {
            // 層を回している間は、その層のほかは比べない
            if let tr = turn, tr.axis != a { continue }
            var layer = 0
            for l in [-1, 1] where hit.filter({ SLOTS[$0.slot].pos[a] == l }).count >= hit.count - 1 { layer = l }
            if layer == 0 || hit.filter({ SLOTS[$0.slot].pos[a] == layer }).count < o.holdMin - 1 { continue }
            if let tr = turn, tr.layer != layer { continue }
            // 軸 a のまわりの回り φ（cos・sin の成分から。JS と同じ計算）を層へ: 体 = p0 · Rot_a(−φ)
            let c = a == 0 ? D[4] : D[0], s = a == 0 ? D[7] : a == 1 ? D[2] : D[3]
            let h = JSMath.hypot([c, s])
            if !(h > 1e-9) { continue }
            let phi = s < 0 ? -FdLibm.acos(c / h) : FdLibm.acos(c / h)
            let cs = c / h, sn = -s / h
            let Ra = a == 0 ? [1, 0, 0, 0, cs, -sn, 0, sn, cs] : a == 1 ? [cs, 0, sn, 0, 1, 0, -sn, 0, cs] : [cs, -sn, 0, sn, cs, 0, 0, 0, 1]
            let hp = LatticePose(R: orthonormal(mulRR(p0.R, Ra)), t: p0.t)
            var same = false
            if let tr = turn, tr.axis == a, tr.layer == layer { same = true }
            let ht = LatticeTurn(axis: a, layer: layer, angle: phi)
            let cost = work.cost(cam, Rigid(hp), ht)
            if cost.freeHits == 0 { continue }
            return (hp, ht, cost, same)
        }
        return nil
    }

    public func step(_ t: Double, _ markers: [LatticeMarker], _ quads: [LatticeQuad]) -> LatticeOut {
        let o = options
        var out = LatticeOut(t: t)
        let prevT = lastT
        lastT = t
        work.load(markers, quads, o.fit)
        if pose == nil || t - lastSeen > o.lostMs {
            turn = nil
            prev = nil
            guard let c = acquire(markers, quads) else { return out }
            pose = c.pose
            lastSeen = t
            return emit(&out, c.pose, nil, c.cost, markers)
        }
        let cur = pose!
        var pose0 = cur
        if let pv = prev, prevT - pv.t > 0, prevT - pv.t < 100 {
            let k = (t - prevT) / (prevT - pv.t)
            let dR = mulRR(cur.R, transpose(pv.pose.R))
            let w = logRot(dR).map { $0 * k }
            pose0 = LatticePose(R: orthonormal(mulRR(expRot(w), cur.R)), t: (0..<3).map { cur.t[$0] + (cur.t[$0] - pv.pose.t[$0]) * k })
        }
        struct C { var pose: LatticePose; var turn: LatticeTurn?; var cost: LatticeCost; var score: Double }
        var cands: [C] = []
        let from = Rigid(pose0)
        work.prepareScan(cam, from)
        let add = { (turn: LatticeTurn?, span: Double, fresh: Bool) in
            var t0 = turn
            if let tr = turn, span > 0 {
                t0 = LatticeTurn(axis: tr.axis, layer: tr.layer, angle: self.work.scanTurn(self.cam, from, tr.axis, tr.layer, tr.angle, span, o.scanStep))
            }
            let r = refineLattice(self.cam, from, t0, o.fit, self.work)
            let cost = self.work.cost(self.cam, r.pose, r.turn)
            if r.turn != nil && (cost.freeHits == 0 || cost.bodyHits == 0) { return }
            let score = cost.cost + (r.turn != nil ? o.freePenalty + (fresh ? o.startPenalty : 0) : 0)
            cands.append(C(pose: r.pose.pose, turn: r.turn, cost: cost, score: score))
        }
        // 層が回っているとする候補の点は、全部の観測がぴったり合っても floor + ペナルティより小さくならない。もうそれより良い候補があれば、
        // 当てはめても選ばれないので飛ばす（止まっている間は 9 通りの層を全部飛ばせる。答えは同じ）
        let floor = -o.fit.quadWeight * Double(quads.count) - 1e-9
        let beaten = { (penalty: Double) -> Bool in
            cands.contains { c in
                // 体が速く回った候補には、後で holdPenalty が足されることがある
                let more = o.holdBody > 0 && t > prevT && rotDeg(cur.R, c.pose.R) / (t - prevT) > o.holdBody ? o.holdPenalty : 0
                return c.score + more < floor + penalty
            }
        }
        add(nil, 0, false)
        if let tr = turn, !beaten(o.freePenalty) { add(LatticeTurn(axis: tr.axis, layer: tr.layer, angle: tr.angle), QUARTER / 2, false) }
        for h in HYPS where !beaten(o.freePenalty + o.startPenalty) {
            if let tr = turn, h.axis == tr.axis, h.layer == tr.layer { continue }
            add(LatticeTurn(axis: h.axis, layer: h.layer, angle: 0), QUARTER / 2, true)
        }
        if o.holdBody > 0 && t > prevT && !cands.isEmpty && cands[0].turn == nil {
            let dt = t - prevT
            if let h = holdCandidate(cur, cands[0].pose, cands[0].cost.matches, dt, markers, quads) {
                for k in cands.indices where rotDeg(cur.R, cands[k].pose.R) / dt > o.holdBody { cands[k].score += o.holdPenalty }
                cands.append(C(pose: h.pose, turn: h.turn, cost: h.cost, score: h.cost.cost + o.freePenalty + (h.same ? 0 : o.startPenalty)))
            }
        }
        var bi = -1
        for k in cands.indices where bi < 0 || cands[k].score < cands[bi].score { bi = k }
        var best: C? = bi >= 0 ? cands[bi] : nil
        if bi < 0 || Double(cands[bi].cost.inliers) < JSMath.max(o.minHits, Double(markers.count - cands[bi].cost.inliers)) {
            if let c = acquire(markers, quads), bi < 0 || c.cost.cost + o.startPenalty < cands[bi].score {
                best = C(pose: c.pose, turn: nil, cost: c.cost, score: c.cost.cost)
            }
        }
        guard let b = best, Double(b.cost.inliers) + o.fit.quadWeight * Double(b.cost.quadHits) >= o.minHits else {
            out.status = .coast
            out.pose = pose
            return out
        }
        var ended: LatticeEnded?
        let prevTurn = turn
        if let bt = b.turn, let pt = prevTurn, bt.axis == pt.axis, bt.layer == pt.layer {
            let total = pt.base + pt.angle + wrapQ(bt.angle - pt.angle)
            turn = Turn(axis: pt.axis, layer: pt.layer, base: total - bt.angle, angle: bt.angle, start: pt.start)
        } else {
            if let pt = prevTurn { ended = endOf(pt, prevT) }
            turn = b.turn.map { Turn(axis: $0.axis, layer: $0.layer, base: 0, angle: $0.angle, start: t) }
        }
        if let tr = turn, let pv = prev, abs(wrapQ(tr.angle)) < o.endAngle {
            let total = tr.base + tr.angle
            let rate = abs(wrapQ(b.turn!.angle - pv.angle)) / JSMath.max(1, t - prevT)
            if abs(total) > QUARTER / 2 && rate < o.stopRate {
                ended = endOf(tr, t)
                turn = nil
            }
        }
        if o.holdBody > 0 && t > prevT && rotDeg(cur.R, b.pose.R) / (t - prevT) <= o.holdBody / 3 { calm = (t, b.pose) }
        prev = (t, b.pose, b.turn?.angle ?? 0)
        pose = b.pose
        lastSeen = t
        out.ended = ended
        return emit(&out, b.pose, turn.map { LatticeTurn(axis: $0.axis, layer: $0.layer, angle: $0.base + $0.angle) }, b.cost, markers, b.turn)
    }

    private func endOf(_ tr: Turn, _ t: Double) -> LatticeEnded? {
        let quarters = JSMath.round((tr.base + tr.angle) / QUARTER)
        if quarters == 0 { return nil }
        let R = pose!.R
        let M = [R[0], R[1], R[2], -R[3], -R[4], -R[5], -R[6], -R[7], -R[8]]
        let a = [M[tr.axis], M[3 + tr.axis], M[6 + tr.axis]]
        var k = 0
        for i in 1..<3 where abs(a[i]) > abs(a[k]) { k = i }
        return LatticeEnded(axis: tr.axis, layer: tr.layer, quarters: Int(quarters), start: tr.start, end: t, cameraAxis: Double(k + 1) * JSMath.sign(a[k]))
    }

    private func emit(_ out: inout LatticeOut, _ pose: LatticePose, _ turnOut: LatticeTurn?, _ cost: LatticeCost, _ markers: [LatticeMarker], _ fitTurn: LatticeTurn? = nil) -> LatticeOut {
        out.status = .track
        out.pose = pose
        out.turn = turnOut
        out.turnStart = turn?.start ?? .nan
        out.inliers = cost.inliers
        out.outliers = markers.count - cost.inliers
        out.quadHits = cost.quadHits
        out.freeHits = cost.freeHits
        let cam = CAMERA_SLOTS[nearestOrientation(pose.R)]
        var sight = [Int16](repeating: -1, count: 54)
        let near = fitTurn == nil || abs(wrapQ(fitTurn!.angle)) < options.endAngle
        for m in cost.matches {
            if m.obs >= markers.count { continue }
            if m.free && !near { continue }
            // 90° 近くまで回った層の札は、回した先のマスに（JS の turnedSight）
            sight[cam[QuarterTurns.place(m.slot, fitTurn)]] = Int16(markers[m.obs].id)
        }
        out.sight = sight
        return out
    }

    /// マーカーだけから姿勢を探す（層の回しの読み LayerPair が、見失ったときに使う）
    func acquire(_ markers: [LatticeMarker]) -> LatticePose? {
        work.load(markers, [], options.fit)
        return acquire(markers, [])?.pose
    }

    private func acquire(_ markers: [LatticeMarker], _ quads: [LatticeQuad]) -> (pose: LatticePose, cost: LatticeCost)? {
        let o = options
        var best: (pose: LatticePose, cost: LatticeCost)?
        for m in markers {
            for p0 in posesFromMarker(cam, m) {
                let r = refineLattice(cam, Rigid(p0), nil, o.fit, work)
                let cost = work.cost(cam, r.pose, nil)
                if best == nil || cost.cost < best!.cost.cost { best = (r.pose.pose, cost) }
            }
            if let b = best, b.cost.inliers == markers.count { break }
        }
        guard let b = best, Double(b.cost.inliers) >= o.minHits else { return nil }
        return b
    }
}
