// 層の回しの読み（src/track/shape/layerPair.ts の LayerPair を Swift に移したもの。しくみはそちらの先頭）。同じ入力なら JS と 1 ビットまで同じ答えにする
// （tests/debug/nativeLattice.debug.test.ts → swift test --filter LayerPair）ので、足し算・掛け算の順番は JS のまま
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

/// 1 フレームの決まった答え。JS へは答えの「回し終わり」の欄で送る（latticeWire.ts）
public struct PairStep: Equatable {
    public var t: Double
    public var axis: Int
    public var a0: Double // −側の層の角度
    public var a1: Double // ＋側
    public var fresh: Bool
    public var face0: Int // −側の面（−1 = まだ分からない）
    public var face1: Int

    /// encodeOut の答え（v の最後の 81 個）の「回し終わり」の欄を、この答えに替える
    public func write(_ v: inout [Double]) {
        let k = v.count - 6
        v[k] = Double(100 + axis + (fresh ? 10 : 0))
        v[k + 1] = a0
        v[k + 2] = a1
        v[k + 3] = t
        v[k + 4] = Double((face0 + 1) * 10 + face1 + 1)
        v[k + 5] = .nan
    }
}

public struct PairOptions {
    public var width = 6
    public var tol = 0.4
    public var tolMin = 3.0
    public var bodyPrior = 0.3
    public var layerPrior = 0.03
    public var slip = 1.0
    public var change = 0.5
    public var leave = 1.0
    public var shut = 35.0
    public var body = 0.3
    public var bodyRate = 0.5
    public var layer = 0.1
    public var layerRate = 1.5
    public var slack = 0.1
    public var drop = 8.0
    public var still = 0.1
    public var cap = 8.0
    public var lost = 6.0
    public var jump = 3.0
    public var lagMs = 150.0
    public init() {}
}

private let QUARTER = Double.pi / 2
private let DEG = 180 / Double.pi
private let NONE: UInt8 = 255

@inline(__always) private func near(_ a: Double) -> Double { a - QUARTER * JSMath.round(a / QUARTER) }
@inline(__always) private func quarters(_ a: Double) -> Int { ((Int(JSMath.round(a / QUARTER)) % 4) + 4) % 4 }

private func rotDeg(_ a: Rigid, _ b: Rigid) -> Double {
    let tr = a.r0 * b.r0 + a.r1 * b.r1 + a.r2 * b.r2 + a.r3 * b.r3 + a.r4 * b.r4 + a.r5 * b.r5 + a.r6 * b.r6 + a.r7 * b.r7 + a.r8 * b.r8
    return FdLibm.acos(JSMath.max(-1, JSMath.min(1, (tr - 1) / 2))) * DEG
}

// マス × 向き（s * 4 + r）を格子の回転で動かした先
private func moved(_ R: [Double]) -> [UInt8] {
    var out = [UInt8](repeating: 0, count: 216)
    let far = { (a: [Double], b: [Double]) in JSMath.hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]) }
    for s in 0..<54 {
        let c = mulRV(R, SLOTS[s].c)
        let s2 = SLOTS.firstIndex { far($0.c, c) < 0.01 }!
        for r in 0..<4 {
            let k = mulRV(R, SLOTS[s].corners[r][0])
            out[s * 4 + r] = UInt8(s2 * 4 + (0..<4).first { far(SLOTS[s2].corners[$0][0], k) < 0.01 }!)
        }
    }
    return out
}
private let TURNED: [[[UInt8]]] = (0..<3).map { a in
    (0..<4).map { n in
        let c = [1.0, 0, -1, 0][n], s = [0.0, 1, 0, -1][n]
        return moved(a == 0 ? [1, 0, 0, 0, c, -s, 0, s, c] : a == 1 ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1])
    }
}
private let WHOLE: [(R: [Double], at: [UInt8])] = LATTICE_ORIENTATIONS.map { Q in
    let R = Q.map { Double($0) }
    return (R, moved(R))
}

// 覚えたセンターの ID から、軸 axis の側 side にある面（向き 24 通りのうち、いちばん多くのセンターが合うもの）
private func faceAt(_ home: [UInt8], _ axis: Int, _ side: Int) -> Int {
    var bestN = 0, bestK = -1
    for k in 0..<24 {
        var n = 0
        for f in 0..<6 {
            let h = home[f * 9 + 4]
            if h != NONE && WHOLE[k].at[(f * 9 + 4) * 4] >> 2 == h >> 2 { n += 1 }
        }
        if n > bestN { (bestN, bestK) = (n, k) }
    }
    if bestK < 0 { return -1 }
    for f in 0..<6 where Int(SLOTS[Int(WHOLE[bestK].at[(f * 9 + 4) * 4] >> 2)].n[axis]) == side { return f }
    return -1
}

public final class LayerPair {
    private struct Fit {
        var pose: Rigid
        var a0: Double
        var a1: Double
        var cost = 0.0
        var hits: [Int16] // 観測ごとのマス × 4 + 向き（−1 = 合わない）
        var inliers = 0
        var slips = 0
    }
    private final class Node {
        let f: Fit
        let axis: Int
        var home: [UInt8] // ID → 角度 0 のときのマス × 4 + 向き
        var sure: [UInt8]
        var total: Double
        var prev: Node?
        let t: Double
        let frame: Int
        let fresh: Bool
        init(_ f: Fit, _ axis: Int, _ home: [UInt8], _ sure: [UInt8], _ total: Double, _ prev: Node?, _ t: Double, _ frame: Int, _ fresh: Bool) {
            (self.f, self.axis, self.home, self.sure, self.total, self.prev, self.t, self.frame, self.fresh) = (f, axis, home, sure, total, prev, t, frame, fresh)
        }
    }

    public var cam: LatticeCamera
    private let o: PairOptions
    private var nodes: [Node] = []
    private var frame = -1
    private var done = -1
    private var settled: [PairStep] = [] // 決まって、まだ渡していない答え（古い順）
    private var given = 0
    private let finder: LatticeTracker // 見失ったときに姿勢を探す

    // 観測（load で入れる）
    private var nm = 0
    private var cap = 0
    private var MC = UnsafeMutablePointer<Double>.allocate(capacity: 0) // 四隅 8・真ん中 2・辺
    private var ID = UnsafeMutablePointer<Int>.allocate(capacity: 0)
    // 作業場（JS と同じ名前）
    private let ROT = UnsafeMutablePointer<Double>.allocate(capacity: 27)
    private let MID = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 2)
    private let UV = UnsafeMutablePointer<Double>.allocate(capacity: 54 * 8)
    private let DONE = UnsafeMutablePointer<Bool>.allocate(capacity: 54)
    private let USED = UnsafeMutablePointer<Bool>.allocate(capacity: 54)
    private let KN = UnsafeMutablePointer<Int>.allocate(capacity: 3)
    private let KS = UnsafeMutablePointer<Int>.allocate(capacity: 54 * 3)
    private static let LIST_MAX = 512
    private let LD = UnsafeMutablePointer<Double>.allocate(capacity: LIST_MAX)
    private let LI = UnsafeMutablePointer<Int>.allocate(capacity: LIST_MAX)
    private let LS = UnsafeMutablePointer<Int>.allocate(capacity: LIST_MAX)
    private let JU = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    private let JV = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    private let SYS = UnsafeMutablePointer<Double>.allocate(capacity: 72)
    private let SOL = UnsafeMutablePointer<Double>.allocate(capacity: 8)
    private let geo = LatticeGeo.shared

    public init(cam: LatticeCamera, options: PairOptions = PairOptions()) {
        self.cam = cam
        o = options
        // 姿勢を探すのは JS の LatticeTracker の既定の設定で（使うのは acquire だけ）
        finder = LatticeTracker(cam: cam)
    }
    deinit {
        for p in [MC, ROT, MID, UV, LD, JU, JV, SYS, SOL] { p.deallocate() }
        for p in [ID, KN, KS, LI, LS] { p.deallocate() }
        DONE.deallocate()
        USED.deallocate()
    }

    /// 決まった答えを、古い方から 1 つ（JS へは 1 フレームに 1 つずつ送る。決まる数はフレームより多くならない）
    public func next() -> PairStep? {
        if given == settled.count {
            settled.removeAll(keepingCapacity: true)
            given = 0
            return nil
        }
        given += 1
        return settled[given - 1]
    }

    private func load(_ markers: [LatticeMarker]) {
        nm = markers.count
        if nm > cap {
            MC.deallocate()
            ID.deallocate()
            cap = nm * 2
            MC = .allocate(capacity: cap * 11)
            ID = .allocate(capacity: cap)
        }
        for i in 0..<nm {
            let m = markers[i], v = MC + i * 11
            for k in 0..<8 { v[k] = m.corners[k] }
            v[8] = (v[0] + v[4]) / 2
            v[9] = (v[1] + v[5]) / 2
            v[10] = m.side
            ID[i] = m.id
        }
    }

    // R · Rot_axis(th) を ROT の o 番目から
    private func sideRot(_ p: Rigid, _ axis: Int, _ th: Double, _ o: Int) {
        let c = FdLibm.cos(th), s = FdLibm.sin(th)
        let b = (axis + 1) % 3, d = (axis + 2) % 3
        withUnsafeBytes(of: p) { raw in
            let R = raw.baseAddress!.assumingMemoryBound(to: Double.self)
            for r in Swift.stride(from: 0, to: 9, by: 3) {
                ROT[o + r + axis] = R[r + axis]
                ROT[o + r + b] = R[r + b] * c + R[r + d] * s
                ROT[o + r + d] = R[r + d] * c - R[r + b] * s
            }
        }
    }

    // 3 つの層の回転と、見えているマスの真ん中を写したもの。四隅は使うマスだけ後で写す（corners）
    private func project(_ pose: Rigid, _ axis: Int, _ a0: Double, _ a1: Double) {
        let f = cam.f, cx = cam.cx, cy = cam.cy
        sideRot(pose, axis, a0, 0)
        sideRot(pose, axis, 0, 9)
        sideRot(pose, axis, a1, 18)
        KN[0] = 0
        KN[1] = 0
        KN[2] = 0
        for s in 0..<54 {
            let R = ROT + (geo.pos[s * 3 + axis] + 1) * 9
            let c = geo.c + s * 3, n = geo.n + s * 3
            let p0 = R[0] * c[0] + R[1] * c[1] + R[2] * c[2] + pose.t0
            let p1 = R[3] * c[0] + R[4] * c[1] + R[5] * c[2] + pose.t1
            let p2 = R[6] * c[0] + R[7] * c[1] + R[8] * c[2] + pose.t2
            if p2 < 1 { continue }
            let d0 = (R[0] * n[0] + R[1] * n[1] + R[2] * n[2]) * p0
            let d1 = (R[3] * n[0] + R[4] * n[1] + R[5] * n[2]) * p1
            let d2 = (R[6] * n[0] + R[7] * n[1] + R[8] * n[2]) * p2
            let dot = d0 + d1 + d2
            if dot >= 0 || dot * dot < 0.0025 * (p0 * p0 + p1 * p1 + p2 * p2) { continue }
            MID[s * 2] = cx + (f * p0) / p2
            MID[s * 2 + 1] = cy + (f * p1) / p2
            DONE[s] = false
            let k = geo.kind[s]
            KS[k * 54 + KN[k]] = s
            KN[k] += 1
        }
    }
    private func corners(_ pose: Rigid, _ axis: Int, _ s: Int) {
        let R = ROT + (geo.pos[s * 3 + axis] + 1) * 9
        for k in 0..<4 {
            let q = geo.corners + (s * 16 + k) * 3
            let z = R[6] * q[0] + R[7] * q[1] + R[8] * q[2] + pose.t2
            UV[s * 8 + 2 * k] = cam.cx + (cam.f * (R[0] * q[0] + R[1] * q[1] + R[2] * q[2] + pose.t0)) / z
            UV[s * 8 + 2 * k + 1] = cam.cy + (cam.f * (R[3] * q[0] + R[4] * q[1] + R[5] * q[2] + pose.t1)) / z
        }
        DONE[s] = true
    }

    // 観測をマスに当てる（同じマスは 1 つだけ。覚えたマスに合うものが先、次にずれの小さい順）
    private func match(_ x: inout Fit, _ axis: Int, _ home: [UInt8]?, _ wide: Double) {
        project(x.pose, axis, x.a0, x.a1)
        var n = 0
        for i in 0..<nm {
            let mc = MC + i * 11
            x.hits[i] = -1
            let tol = JSMath.max(o.tolMin, o.tol * mc[10]) * wide
            let lim = 4 * tol * tol
            let mx = mc[8], my = mc[9]
            let kind = markerKind(ID[i])
            let h = home.map { Int($0[ID[i]]) } ?? Int(NONE)
            for q in 0..<KN[kind] {
                let s = KS[kind * 54 + q]
                let dx = MID[s * 2] - mx, dy = MID[s * 2 + 1] - my
                if dx * dx + dy * dy > lim { continue }
                if !DONE[s] { corners(x.pose, axis, s) }
                for r in 0..<4 {
                    var d = 0.0
                    for k in 0..<4 {
                        if !(d < lim) { break }
                        let j = s * 8 + 2 * ((k + r) & 3)
                        let u = UV[j] - mc[2 * k], v = UV[j + 1] - mc[2 * k + 1]
                        d += u * u + v * v
                    }
                    if d >= lim || n >= LayerPair.LIST_MAX { continue }
                    let at = s * 4 + r
                    let key = h == at ? d / lim - 1 : d / lim
                    var j = n
                    n += 1
                    while j > 0 && key < LD[j - 1] {
                        LD[j] = LD[j - 1]
                        LI[j] = LI[j - 1]
                        LS[j] = LS[j - 1]
                        j -= 1
                    }
                    LD[j] = key
                    LI[j] = i
                    LS[j] = at
                }
            }
        }
        for s in 0..<54 { USED[s] = false }
        x.cost = Double(nm)
        x.inliers = 0
        x.slips = 0
        for j in 0..<n {
            let i = LI[j], s = LS[j] >> 2
            if x.hits[i] >= 0 || USED[s] { continue }
            x.hits[i] = Int16(LS[j])
            USED[s] = true
            x.inliers += 1
            x.cost += (LD[j] < 0 ? LD[j] + 1 : LD[j]) - 1
            if let h = home?[ID[i]], h != NONE, Int(h) != LS[j] { x.slips += 1 }
        }
    }

    // 姿勢（傾き 3・場所 3）と両側の層の角度 2 を、四隅のずれが小さくなるように合わせる
    private func fit(_ pose0: Rigid, _ axis: Int, _ a0: Double, _ a1: Double, _ home: [UInt8]) -> Fit {
        var x = Fit(pose: pose0, a0: a0, a1: a1, hits: [Int16](repeating: -1, count: nm))
        let z0 = cam.f / pose0.t2
        let w0 = z0 * z0
        var w1 = 0.0, w2 = 0.0, w3 = 0.0
        let M = SYS, d = SOL, JU = self.JU, JV = self.JV
        for it in 0..<5 {
            match(&x, axis, home, it == 0 ? 3 : it == 1 ? 1.5 : 1)
            for k in 0..<72 { M[k] = 0 }
            let P = x.pose
            let e0 = axis == 0 ? P.r0 : axis == 1 ? P.r1 : P.r2
            let e1 = axis == 0 ? P.r3 : axis == 1 ? P.r4 : P.r5
            let e2 = axis == 0 ? P.r6 : axis == 1 ? P.r7 : P.r8
            for i in 0..<nm {
                let hit = Int(x.hits[i])
                if hit < 0 { continue }
                let s = hit >> 2, rr = hit & 3
                let side = geo.pos[s * 3 + axis] + 1
                let R = ROT + side * 9
                let mc = MC + i * 11
                let c = 6 + (side >> 1) // 動く層の列（真ん中の層にはない）
                let last = side == 1 ? 6 : 7
                for k in 0..<4 {
                    let q = geo.corners + (s * 16 + ((k + rr) & 3)) * 3
                    let p0 = R[0] * q[0] + R[1] * q[1] + R[2] * q[2]
                    let p1 = R[3] * q[0] + R[4] * q[1] + R[5] * q[2]
                    let p2 = R[6] * q[0] + R[7] * q[1] + R[8] * q[2]
                    let f = cam.f / (p2 + P.t2)
                    let u = f * (p0 + P.t0)
                    let v = f * (p1 + P.t1)
                    let u5 = -u / (p2 + P.t2)
                    let v5 = -v / (p2 + P.t2)
                    JU[0] = u5 * p1
                    JV[0] = v5 * p1 - f * p2
                    JU[1] = f * p2 - u5 * p0
                    JV[1] = -v5 * p0
                    JU[2] = -f * p1
                    JV[2] = f * p0
                    JU[3] = f
                    JV[3] = 0
                    JU[4] = 0
                    JV[4] = f
                    JU[5] = u5
                    JV[5] = v5
                    if side != 1 {
                        let c2 = e0 * p1 - e1 * p0
                        JU[6] = f * (e1 * p2 - e2 * p1) + u5 * c2
                        JV[6] = f * (e2 * p0 - e0 * p2) + v5 * c2
                    }
                    let ru = mc[2 * k] - cam.cx - u
                    let rv = mc[2 * k + 1] - cam.cy - v
                    for r in 0..<last {
                        let row = M + (r == 6 ? c : r) * 9
                        let ju = JU[r], jv = JV[r]
                        for q2 in r..<last { row[q2 == 6 ? c : q2] += ju * JU[q2] + jv * JV[q2] }
                        row[8] += ju * ru + jv * rv
                    }
                }
            }
            for r in 0..<8 {
                for q in 0..<r { M[r * 9 + q] = M[q * 9 + r] }
                M[r * 10] = M[r * 10] * 1.0001 + 1e-6
            }
            let pb = o.bodyPrior * w0
            M[0] += pb
            M[8] -= pb * w1
            M[10] += pb
            M[17] -= pb * w2
            M[20] += pb
            M[26] -= pb * w3
            let pl = o.layerPrior * w0
            M[60] += pl
            M[62] -= pl * (x.a0 - a0)
            M[70] += pl
            M[71] -= pl * (x.a1 - a1)
            if !solve() { break }
            x.pose.move(d[0], d[1], d[2], d[3], d[4], d[5])
            x.a0 += d[6]
            x.a1 += d[7]
            w1 += d[0]
            w2 += d[1]
            w3 += d[2]
            var len = 0.0
            for r in 0..<8 { len += d[r] * d[r] }
            if it >= 2 && len < 1e-8 { break }
        }
        match(&x, axis, home, 1)
        return x
    }

    // 8 元の連立方程式（SYS → SOL。対称で正。書きつぶす）
    private func solve() -> Bool {
        let M = SYS, out = SOL
        for c in 0..<8 {
            let p = M[c * 9 + c]
            if !(p > 1e-12) { return false }
            for r in Swift.stride(from: c + 1, to: 8, by: 1) {
                let k = M[r * 9 + c] / p
                if k != 0 { for j in (c + 1)..<9 { M[r * 9 + j] -= k * M[c * 9 + j] } }
            }
        }
        for r in Swift.stride(from: 7, through: 0, by: -1) {
            var x = M[r * 9 + 8]
            for j in Swift.stride(from: r + 1, to: 8, by: 1) { x -= M[r * 9 + j] * out[j] }
            out[r] = x / M[r * 9 + r]
        }
        return true
    }

    /// 1 フレーム
    public func push(_ t: Double, _ all: [LatticeMarker]) {
        frame += 1
        let markers = all.contains { $0.id < 0 || $0.id >= 54 } ? all.filter { (0..<54).contains($0.id) } : all
        if markers.count < 2 { return }
        load(markers)
        var next: [Node] = []
        var seen = 0
        let alive = nodes.filter { t - $0.t < 400 }
        var quiet = false // いちばん安い見立てが止まっていて、よく合っている
        for (index, p) in alive.enumerated() {
            if quiet { break }
            let dt = JSMath.max(1, t - p.t)
            var pp: Node?
            if let q = p.prev, !p.fresh, p.t - q.t < 50 { pp = q }
            let bodyCost = { (x: Fit) -> Double in
                let v = rotDeg(p.f.pose, x.pose) / dt / self.o.bodyRate
                return JSMath.min(6, self.o.body * v * v)
            }
            let go = { (axis: Int, home: [UInt8], a0: Double, a1: Double, fresh: Bool, extra: Double) -> Fit in
                let f = self.fit(p.f.pose, axis, a0, a1, home)
                seen = Swift.max(seen, f.inliers)
                var cost = JSMath.min(self.o.cap, f.cost + self.o.slip * Double(f.slips)) + bodyCost(f) + extra
                for (a, from) in [(f.a0, fresh ? 0 : p.f.a0), (f.a1, fresh ? 0 : p.f.a1)] {
                    let v = (abs(a - from) * DEG) / dt / self.o.layerRate
                    cost += JSMath.min(6, self.o.layer * v * v) + self.o.slack * JSMath.min(1, (abs(near(a)) * DEG) / 10)
                }
                next.append(Node(f, axis, home, p.sure, p.total + cost, p, t, self.frame, fresh))
                return f
            }
            // 覚えたマスと違う ID が 2 枚以上: 見えない間に層が 1/4・1/2 回転していた形も比べる
            let jumps = { (axis: Int, home: [UInt8], fresh: Bool, extra: Double, f: Fit) in
                if !(self.o.jump < 50) || f.slips < 2 { return }
                for j in 0..<2 {
                    for q in [-1.0, 1, 2] {
                        let a0 = j == 0 ? f.a0 + q * QUARTER : f.a0
                        let a1 = j == 1 ? f.a1 + q * QUARTER : f.a1
                        let g = self.fit(p.f.pose, axis, a0, a1, home)
                        if g.slips >= f.slips || abs(j == 0 ? g.a0 - a0 : g.a1 - a1) > 0.6 { continue }
                        let cost = JSMath.min(self.o.cap, g.cost + self.o.slip * Double(g.slips)) + bodyCost(g) + extra + self.o.jump * abs(q)
                        next.append(Node(g, axis, home, p.sure, p.total + cost, p, t, self.frame, fresh))
                    }
                }
            }
            // 同じ軸のまま（角度は、前の速さで続けたときと、止まったときから合わせる）
            let same = go(p.axis, p.home, p.f.a0, p.f.a1, false, 0)
            jumps(p.axis, p.home, false, 0, same)
            if index == 0 && same.slips == 0 && same.inliers == nm && same.cost < o.still * Double(nm) {
                let w = JSMath.max(JSMath.max(rotDeg(p.f.pose, same.pose), abs(same.a0 - p.f.a0) * DEG), abs(same.a1 - p.f.a1) * DEG) / dt
                let off = JSMath.max(abs(near(same.a0)), abs(near(same.a1))) * DEG
                if w < 0.1 && off < 5 { quiet = true }
            }
            if quiet { continue }
            if let pp {
                let k = dt / JSMath.max(1, p.t - pp.t)
                let v0 = JSMath.max(-0.6, JSMath.min(0.6, (p.f.a0 - pp.f.a0) * k))
                let v1 = JSMath.max(-0.6, JSMath.min(0.6, (p.f.a1 - pp.f.a1) * k))
                if abs(v0) + abs(v1) > 0.03 { _ = go(p.axis, p.home, p.f.a0 + v0, p.f.a1 + v1, false, 0) }
            }
            // 別の軸へ（両側の層が 90° の倍数の近くにいるときだけ）
            let off0 = abs(near(p.f.a0)) * DEG, off1 = abs(near(p.f.a1)) * DEG
            if JSMath.max(off0, off1) > o.shut { continue }
            let base = LayerPair.settle(p)
            let away = o.change + o.leave * ((off0 / 30) * (off0 / 30) + (off1 / 30) * (off1 / 30))
            for b in 0..<3 where b != p.axis { jumps(b, base, true, away, go(b, base, 0, 0, true, away)) }
        }
        if Double(seen) < JSMath.max(2, Double(nm) / 2) { acquire(t, markers, &next) }
        if next.isEmpty { return }
        // 安い順（同じなら入れた順）
        for i in Swift.stride(from: 1, to: next.count, by: 1) {
            let x = next[i]
            var j = i
            while j > 0 && x.total < next[j - 1].total {
                next[j] = next[j - 1]
                j -= 1
            }
            next[j] = x
        }
        var keep: [Node] = []
        for n in next {
            if keep.count >= o.width || n.total > next[0].total + o.drop { break }
            if keep.contains(where: { $0.axis == n.axis && abs($0.f.a0 - n.f.a0) + abs($0.f.a1 - n.f.a1) < 0.2 && rotDeg($0.f.pose, n.f.pose) < 6 }) { continue }
            keep.append(n)
        }
        let min = keep[0].total
        for n in keep {
            n.total -= min
            learn(n)
        }
        nodes = keep
        settleBefore(t - o.lagMs)
    }

    // どの見立ても合わない: 格子の姿勢を探し直し、24 通りの向きのうち、覚えた ID のマスといちばん合うものにする
    private func acquire(_ t: Double, _ markers: [LatticeMarker], _ next: inout [Node]) {
        finder.cam = cam
        guard let found = finder.acquire(markers) else { return }
        let p = nodes.first
        let home = p.map { LayerPair.settle($0) } ?? [UInt8](repeating: NONE, count: 54)
        let sure = p?.sure ?? [UInt8](repeating: 0, count: 54)
        var x = Fit(pose: Rigid(found), a0: 0, a1: 0, hits: [Int16](repeating: -1, count: nm))
        match(&x, 0, nil, 1)
        var bestN = -1, bestD = 0.0
        var pose = x.pose
        for w in WHOLE {
            var n = 0
            for i in 0..<nm where x.hits[i] >= 0 {
                let h = home[ID[i]]
                if h != NONE && Int(w.at[Int(h)]) == Int(x.hits[i]) { n += 1 }
            }
            let turned = Rigid(LatticePose(R: mulRR(found.R, w.R), t: found.t))
            let d = p.map { rotDeg($0.f.pose, turned) } ?? 0
            if n > bestN || (n == bestN && d < bestD) { (bestN, bestD, pose) = (n, d, turned) }
        }
        for axis in 0..<3 {
            let f = fit(pose, axis, 0, 0, home)
            next.append(Node(f, axis, home, sure, (p?.total ?? 0) + o.lost + JSMath.min(o.cap, f.cost + o.slip * Double(f.slips)), p, t, frame, true))
        }
    }

    // lagMs より前のフレームを決める: いちばん安い見立てから遡ったものを出し、別の見立てから来たものは捨てる
    private func settleBefore(_ t: Double) {
        var out: [Node] = []
        var n = nodes.first
        while let x = n {
            if x.t <= t && x.frame > done { out.append(x) }
            n = x.prev
        }
        guard let last = out.first else { return }
        for x in out.reversed() {
            settled.append(PairStep(t: x.t, axis: x.axis, a0: x.f.a0, a1: x.f.a1, fresh: x.fresh, face0: faceAt(x.home, x.axis, -1), face1: faceAt(x.home, x.axis, 1)))
        }
        done = last.frame
        nodes = nodes.filter {
            var n: Node? = $0
            while let x = n, x.frame > last.frame { n = x.prev }
            return n === last
        }
        last.prev = nil
    }

    /// もうフレームは来ない: 残りを決める
    public func finish() { settleBefore(.infinity) }

    // 軸を替える前に、両側の層の 90° ごとの回りを、覚えたマスに反映する
    private static func settle(_ p: Node) -> [UInt8] {
        let n0 = quarters(p.f.a0), n1 = quarters(p.f.a1)
        if n0 == 0 && n1 == 0 { return p.home }
        var out = p.home
        for id in 0..<54 where out[id] != NONE {
            let side = SLOTS[Int(out[id] >> 2)].pos[p.axis]
            if side != 0 { out[id] = TURNED[p.axis][side < 0 ? n0 : n1][Int(out[id])] }
        }
        return out
    }

    // 見えた ID のマスを覚える（違うマスに 2 回続けて見えたら書き換える）
    private func learn(_ n: Node) {
        for i in 0..<nm {
            if n.f.hits[i] < 0 { continue }
            let h = UInt8(n.f.hits[i]), id = ID[i]
            if n.home[id] == h {
                n.sure[id] = Swift.min(4, n.sure[id] + 1)
            } else if n.home[id] == NONE || n.sure[id] <= 1 {
                // センターが違うマスだった: 向きを取り違えていたので、今見えていないほかのセンターの覚えも捨てる
                if id % 9 == 4 && n.home[id] != NONE && n.home[id] >> 2 != h >> 2 {
                    for f in 0..<6 where !(0..<nm).contains(where: { ID[$0] == f * 9 + 4 }) { n.home[f * 9 + 4] = NONE }
                }
                n.home[id] = h
                n.sure[id] = 1
            } else {
                n.sure[id] -= 1
            }
        }
    }
}
