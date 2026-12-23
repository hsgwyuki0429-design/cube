// キューブ当てはめ（src/track/shape/lattice.ts の LatticeTracker を Swift に移したもの）。毎フレーム、3×3×3 の格子（54 マス）を画像に写し、
// 読めたマーカーと ID の読めない四角が全部いちばんよく合う傾き・場所・回っている層の角度を探す。出すものも JS と同じ（姿勢・層・読み・回し終わり）。
// **JS と全く同じ答えにすること**（変えたら両方。tests/debug/nativeLattice.debug.test.ts → swift test --filter Lattice）。そのため計算の順番・
// 式の形は JS のまま。Math.hypot・Math.round・Math.max は JS と同じ値になる形で書く（JSMath）
import Foundation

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
        var sum = 0.0, comp = 0.0
        for v in [x, y, z] {
            let n = v / m
            let s = n * n - comp
            let p = sum + s
            comp = (p - sum) - s
            sum = p
        }
        return sum.squareRoot() * m
    }

    static func hypot(_ vs: [Double]) -> Double {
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

private let MARKER_SIDE = 0.84 * 0.84
private func kindOfCell(_ cell: Int) -> Int { cell == 4 ? 2 : cell % 2 == 1 ? 1 : 0 }
@inline(__always) func markerKind(_ id: Int) -> Int { kindOfCell(((id % 9) + 9) % 9) }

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
    let kind = UnsafeMutablePointer<Int>.allocate(capacity: 54)
    let pos = UnsafeMutablePointer<Int>.allocate(capacity: 54 * 3)
    private init() {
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

/// マスを画像に写したもの（54 マス × 真ん中と四隅の 5 点）
final class SlotProj {
    let ok = UnsafeMutablePointer<UInt8>.allocate(capacity: 54) // 0 = 見えない・1 = 見える
    let free = UnsafeMutablePointer<UInt8>.allocate(capacity: 54)
    let p = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 10) // 真ん中 u,v・四隅 u,v
    init() {
        ok.initialize(repeating: 0, count: 54)
        free.initialize(repeating: 0, count: 54)
        p.initialize(repeating: 0, count: 54 * 10)
    }
    deinit {
        ok.deallocate()
        free.deallocate()
        p.deallocate()
    }
}

/// 当てはめの作業場（フレームごとに配列を作り直さない）
final class LatticeWork {
    let proj = SlotProj() // matchLattice が自分で写すとき
    let scan = SlotProj() // scanTurn
    var cand: [(key: Double, i: Int, m: LatticeMatch)] = []
    var usedObs: [Bool] = []
    var usedSlot = [Bool](repeating: false, count: 54)
    let Af = UnsafeMutablePointer<Double>.allocate(capacity: 49)
    let b = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    let ju = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    let jv = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    init() {
        cand.reserveCapacity(256)
        ju.initialize(repeating: 0, count: 7)
        jv.initialize(repeating: 0, count: 7)
    }
    deinit {
        Af.deallocate()
        b.deallocate()
        ju.deallocate()
        jv.deallocate()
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

/// which: 0 = 全部・1 = 回っている層のマスだけ・2 = 回っていない層のマスだけ
func projectSlots(_ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?, _ P: SlotProj, _ which: Int = 0) {
    let g = LatticeGeo.shared
    let R = pose.R, t = pose.t
    let r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8]
    let t0 = t[0], t1 = t[1], t2 = t[2]
    let f = cam.f, cx = cam.cx, cy = cam.cy
    let axis = turn?.axis ?? -1
    let layer = turn?.layer ?? 0
    let cs = turn != nil ? FdLibm.cos(turn!.angle) : 1
    let sn = turn != nil ? FdLibm.sin(turn!.angle) : 0
    let out = P.p
    for s in 0..<54 {
        let free = axis >= 0 && g.pos[s * 3 + axis] == layer
        if (which == 1 && !free) || (which == 2 && free) { continue }
        P.free[s] = free ? 1 : 0
        var c0 = g.c[s * 3], c1 = g.c[s * 3 + 1], c2 = g.c[s * 3 + 2]
        var n0_ = g.n[s * 3], n1_ = g.n[s * 3 + 1], n2_ = g.n[s * 3 + 2]
        if free {
            rot3(axis, cs, sn, &c0, &c1, &c2)
            rot3(axis, cs, sn, &n0_, &n1_, &n2_)
        }
        let p0 = r0 * c0 + r1 * c1 + r2 * c2 + t0
        let p1 = r3 * c0 + r4 * c1 + r5 * c2 + t1
        let p2 = r6 * c0 + r7 * c1 + r8 * c2 + t2
        let n0 = r0 * n0_ + r1 * n1_ + r2 * n2_
        let n1 = r3 * n0_ + r4 * n1_ + r5 * n2_
        let n2 = r6 * n0_ + r7 * n1_ + r8 * n2_
        P.ok[s] = 0
        if -(n0 * p0 + n1 * p1 + n2 * p2) / JSMath.hypot3(p0, p1, p2) < 0.05 { continue }
        let o = s * 10
        // projectPt と同じ計算
        var x0 = c0, x1 = c1, x2 = c2
        var ok = true
        var k = -1
        while ok && k < 4 {
            if k >= 0 {
                let b = ((s * 4) * 4 + k) * 3
                x0 = g.corners[b]
                x1 = g.corners[b + 1]
                x2 = g.corners[b + 2]
                if free { rot3(axis, cs, sn, &x0, &x1, &x2) }
            }
            let q0 = r0 * x0 + r1 * x1 + r2 * x2
            let q1 = r3 * x0 + r4 * x1 + r5 * x2
            let q2 = r6 * x0 + r7 * x1 + r8 * x2
            let z = q2 + t2
            if z < 0.5 {
                ok = false
                break
            }
            let j = o + 2 + 2 * k
            out[j] = cx + (f * (q0 + t0)) / z
            out[j + 1] = cy + (f * (q1 + t1)) / z
            k += 1
        }
        if ok { P.ok[s] = 1 }
    }
}

struct LatticeMatch {
    var obs: Int
    var slot: Int
    var rot: Int
    var d2: Double
    var tol: Double
    var free: Bool
}

@inline(__always) private func sq(_ x: Double) -> Double { x * x }

/// 姿勢と回っている層から、観測をマスに当てる（同じマスには 1 つだけ。ずれの小さい順に決める）。P を渡せばそれを写したものとして使う
func matchLattice(_ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?, _ markers: [LatticeMarker], _ quads: [LatticeQuad], _ o: FitOptions, _ w: LatticeWork, _ wide: Double = 1, _ P0: SlotProj? = nil) -> [LatticeMatch] {
    let P: SlotProj
    if let q = P0 { P = q } else {
        P = w.proj
        projectSlots(cam, pose, turn, P)
    }
    let g = LatticeGeo.shared
    let pp = P.p
    w.cand.removeAll(keepingCapacity: true)
    for i in 0..<markers.count {
        let m = markers[i]
        let kind = markerKind(m.id)
        let tol = JSMath.max(o.tolMin, o.tol * m.side) * wide
        let tol2 = tol * tol
        m.corners.withUnsafeBufferPointer { mc in
            let mx = (mc[0] + mc[4]) / 2
            let my = (mc[1] + mc[5]) / 2
            let lim = sq(m.side * 1.5 + tol)
            for s in 0..<54 {
                if P.ok[s] == 0 || g.kind[s] != kind { continue }
                let b = s * 10
                if sq(pp[b] - mx) + sq(pp[b + 1] - my) > lim { continue }
                var bd = Double.infinity
                var br = 0
                for r in 0..<4 {
                    var d = 0.0
                    for k in 0..<4 {
                        let j = b + 2 + 2 * ((k + r) & 3)
                        d += sq(pp[j] - mc[2 * k]) + sq(pp[j + 1] - mc[2 * k + 1])
                    }
                    if d < bd {
                        bd = d
                        br = r
                    }
                }
                bd /= 4
                if bd < tol2 {
                    w.cand.append((bd / tol2, w.cand.count, LatticeMatch(obs: i, slot: s, rot: br, d2: bd, tol: tol, free: P.free[s] != 0)))
                }
            }
        }
    }
    for i in 0..<quads.count {
        let q = quads[i]
        let tol = JSMath.max(o.tolMin, o.tol * q.side) * wide
        let tol2 = tol * tol
        let qx = (q.corners[0] + q.corners[2] + q.corners[4] + q.corners[6]) / 4
        let qy = (q.corners[1] + q.corners[3] + q.corners[5] + q.corners[7]) / 4
        for s in 0..<54 {
            if P.ok[s] == 0 { continue }
            let d = sq(pp[s * 10] - qx) + sq(pp[s * 10 + 1] - qy)
            if d < tol2 { w.cand.append((d / tol2, w.cand.count, LatticeMatch(obs: markers.count + i, slot: s, rot: 0, d2: d, tol: tol, free: P.free[s] != 0))) }
        }
    }
    // JS の sort は安定: 同じ値は元の順
    w.cand.sort { $0.key < $1.key || ($0.key == $1.key && $0.i < $1.i) }
    let nObs = markers.count + quads.count
    if w.usedObs.count < nObs { w.usedObs = [Bool](repeating: false, count: nObs) }
    for k in 0..<nObs { w.usedObs[k] = false }
    for k in 0..<54 { w.usedSlot[k] = false }
    var out: [LatticeMatch] = []
    out.reserveCapacity(min(nObs, 54))
    for c in w.cand {
        if w.usedObs[c.m.obs] || w.usedSlot[c.m.slot] { continue }
        w.usedObs[c.m.obs] = true
        w.usedSlot[c.m.slot] = true
        out.append(c.m)
    }
    return out
}

struct LatticeCost {
    var cost: Double
    var matches: [LatticeMatch]
    var inliers: Int
    var quadHits: Int
    var freeHits: Int
    var bodyHits: Int
}

func latticeCost(_ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?, _ markers: [LatticeMarker], _ quads: [LatticeQuad], _ o: FitOptions, _ w: LatticeWork, _ P: SlotProj? = nil) -> LatticeCost {
    let matches = matchLattice(cam, pose, turn, markers, quads, o, w, 1, P)
    var cost = Double(markers.count)
    var inliers = 0, quadHits = 0, freeHits = 0
    for m in matches {
        let r = m.d2 / (m.tol * m.tol)
        if m.obs < markers.count {
            cost += r - 1
            inliers += 1
        } else {
            cost -= o.quadWeight * (1 - r)
            quadHits += 1
        }
        if m.free { freeHits += 1 }
    }
    return LatticeCost(cost: cost, matches: matches, inliers: inliers, quadHits: quadHits, freeHits: freeHits, bodyHits: matches.count - freeHits)
}

private let WIDEN: [Double] = [3, 2, 1.5]

/// 姿勢と層の角度を合わせる（当てるマスを毎回決め直すガウス・ニュートン）
func refineLattice(_ cam: LatticeCamera, _ pose0: LatticePose, _ turn0: LatticeTurn?, _ markers: [LatticeMarker], _ quads: [LatticeQuad], _ o: FitOptions, _ w: LatticeWork) -> (pose: LatticePose, turn: LatticeTurn?) {
    let g = LatticeGeo.shared
    var pose = pose0
    var turn = turn0
    let np = 6 + (turn != nil ? 1 : 0)
    let Af = w.Af, b = w.b, ju = w.ju, jv = w.jv
    let f = cam.f, cx = cam.cx, cy = cam.cy
    var it = 0
    while it < o.iterations {
        defer { it += 1 }
        let wide = it < WIDEN.count ? WIDEN[it] : 1
        let matches = matchLattice(cam, pose, turn, markers, quads, o, w, wide)
        if matches.isEmpty { break }
        Af.update(repeating: 0, count: np * np)
        b.update(repeating: 0, count: np)
        let R = pose.R, t = pose.t
        let r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8]
        let t0 = t[0], t1 = t[1], t2 = t[2]
        let axis = turn?.axis ?? -1
        let cs = turn != nil ? FdLibm.cos(turn!.angle) : 1
        let sn = turn != nil ? FdLibm.sin(turn!.angle) : 0
        let e0: Double = axis == 0 ? 1 : 0
        let e1: Double = axis == 1 ? 1 : 0
        let e2: Double = axis == 2 ? 1 : 0
        @inline(__always) func addPoint(_ X0: Double, _ X1: Double, _ X2: Double, _ free: Bool, _ u: Double, _ v: Double, _ wt: Double) {
            var x0 = X0, x1 = X1, x2 = X2
            if free && axis >= 0 { rot3(axis, cs, sn, &x0, &x1, &x2) }
            let a0 = r0 * x0 + r1 * x1 + r2 * x2
            let a1 = r3 * x0 + r4 * x1 + r5 * x2
            let a2 = r6 * x0 + r7 * x1 + r8 * x2
            let pc0 = a0 + t0
            let pc1 = a1 + t1
            let z = a2 + t2
            if z < 0.5 { return }
            let pu = cx + (f * pc0) / z
            let pv = cy + (f * pc1) / z
            let du0 = f / z
            let du1 = 0.0
            let du2 = (-f * pc0) / (z * z)
            let dv0 = 0.0
            let dv1 = f / z
            let dv2 = (-f * pc1) / (z * z)
            @inline(__always) func col(_ i: Int, _ c0: Double, _ c1: Double, _ c2: Double) {
                ju[i] = du0 * c0 + du1 * c1 + du2 * c2
                jv[i] = dv0 * c0 + dv1 * c1 + dv2 * c2
            }
            col(0, 0, -a2, a1)
            col(1, a2, 0, -a0)
            col(2, -a1, a0, 0)
            col(3, 1, 0, 0)
            col(4, 0, 1, 0)
            col(5, 0, 0, 1)
            if axis >= 0 {
                if free {
                    let k0 = e1 * x2 - e2 * x1
                    let k1 = e2 * x0 - e0 * x2
                    let k2 = e0 * x1 - e1 * x0
                    col(6, r0 * k0 + r1 * k1 + r2 * k2, r3 * k0 + r4 * k1 + r5 * k2, r6 * k0 + r7 * k1 + r8 * k2)
                } else { col(6, 0, 0, 0) }
            }
            let ru = u - pu
            let rv = v - pv
            for i in 0..<np {
                b[i] += wt * (ju[i] * ru + jv[i] * rv)
                for j in i..<np { Af[i * np + j] += wt * (ju[i] * ju[j] + jv[i] * jv[j]) }
            }
        }
        for m in matches {
            if m.obs < markers.count {
                let mk = markers[m.obs]
                for k in 0..<4 {
                    let p = ((m.slot * 4 + m.rot) * 4 + k) * 3
                    addPoint(g.corners[p], g.corners[p + 1], g.corners[p + 2], m.free, mk.corners[2 * k], mk.corners[2 * k + 1], 1)
                }
            } else {
                let q = quads[m.obs - markers.count]
                let p = m.slot * 3
                addPoint(g.c[p], g.c[p + 1], g.c[p + 2], m.free, (q.corners[0] + q.corners[2] + q.corners[4] + q.corners[6]) / 4, (q.corners[1] + q.corners[3] + q.corners[5] + q.corners[7]) / 4, 4 * o.quadWeight)
            }
        }
        var A = [[Double]](repeating: [Double](repeating: 0, count: np), count: np)
        var bb = [Double](repeating: 0, count: np)
        for i in 0..<np {
            bb[i] = b[i]
            for j in 0..<np { A[i][j] = i <= j ? Af[i * np + j] : Af[j * np + i] }
        }
        for i in 0..<np { A[i][i] = A[i][i] * 1.0001 + 1e-6 }
        guard let d = solveLin(A, bb) else { break }
        pose = LatticePose(R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), pose.R)), t: [pose.t[0] + d[3], pose.t[1] + d[4], pose.t[2] + d[5]])
        if turn != nil { turn!.angle += d[6] }
        if JSMath.hypot(d) < 1e-4 && wide == 1 { break }
    }
    return (pose, turn)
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

private func planePose(_ cam: LatticeCamera, _ X: [[Double]], _ uv: [Double]) -> LatticePose? {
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

private func scanTurn(_ cam: LatticeCamera, _ pose: LatticePose, _ axis: Int, _ layer: Int, _ around: Double, _ span: Double, _ step: Double, _ markers: [LatticeMarker], _ quads: [LatticeQuad], _ o: FitOptions, _ w: LatticeWork) -> Double {
    var best = around
    var bc = Double.infinity
    let P = w.scan
    projectSlots(cam, pose, LatticeTurn(axis: axis, layer: layer, angle: 0), P, 2)
    var a = around - span
    while a <= around + span + 1e-9 {
        let turn = LatticeTurn(axis: axis, layer: layer, angle: a)
        projectSlots(cam, pose, turn, P, 1)
        let c = latticeCost(cam, pose, turn, markers, quads, o, w, P).cost
        if c < bc - 1e-9 || (abs(c - bc) < 1e-9 && abs(a - around) < abs(best - around)) {
            bc = c
            best = a
        }
        a += step
    }
    return best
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
            let cost = latticeCost(self.cam, hp, ht, markers, quads, o.fit, self.work)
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
        let add = { (turn: LatticeTurn?, span: Double, fresh: Bool) in
            var t0 = turn
            if let tr = turn, span > 0 {
                t0 = LatticeTurn(axis: tr.axis, layer: tr.layer, angle: scanTurn(self.cam, pose0, tr.axis, tr.layer, tr.angle, span, o.scanStep, markers, quads, o.fit, self.work))
            }
            let r = refineLattice(self.cam, pose0, t0, markers, quads, o.fit, self.work)
            let cost = latticeCost(self.cam, r.pose, r.turn, markers, quads, o.fit, self.work)
            if r.turn != nil && (cost.freeHits == 0 || cost.bodyHits == 0) { return }
            let score = cost.cost + (r.turn != nil ? o.freePenalty + (fresh ? o.startPenalty : 0) : 0)
            cands.append(C(pose: r.pose, turn: r.turn, cost: cost, score: score))
        }
        add(nil, 0, false)
        if let tr = turn { add(LatticeTurn(axis: tr.axis, layer: tr.layer, angle: tr.angle), QUARTER / 2, false) }
        for h in HYPS {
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
            sight[cam[m.slot]] = Int16(markers[m.obs].id)
        }
        out.sight = sight
        return out
    }

    private func acquire(_ markers: [LatticeMarker], _ quads: [LatticeQuad]) -> (pose: LatticePose, cost: LatticeCost)? {
        let o = options
        var best: (pose: LatticePose, cost: LatticeCost)?
        for m in markers {
            for p0 in posesFromMarker(cam, m) {
                let r = refineLattice(cam, p0, nil, markers, quads, o.fit, work)
                let cost = latticeCost(cam, r.pose, nil, markers, quads, o.fit, work)
                if best == nil || cost.cost < best!.cost.cost { best = (r.pose, cost) }
            }
            if let b = best, b.cost.inliers == markers.count { break }
        }
        guard let b = best, Double(b.cost.inliers) >= o.minHits else { return nil }
        return b
    }
}
