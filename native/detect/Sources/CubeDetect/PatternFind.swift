// 枠なしのシール（3×3 の模様だけ）のキューブを、前のコマの情報なしに 1 コマから探す（最初と、見失った後だけ。追うのは予測した場所を読む側）。
// 1. 一色の面に浮いた小さな暗い（青い面では白い）かたまり = 模様の候補を拾う。同じ色のマスが隣り合っても、模様どうしは離れているので 1 マスに 1 つ残る
// 2. 2×2 に並ぶ 4 つ（足りなければ L 字の 3 つ）から、キューブの姿勢の候補をたくさん作る
// 3. 候補ごとに 54 マスを写し、まわりが一色か・真ん中の 9 点が「そのマスにありえる模様」（ピースはマスに決まった向きでしか入らないので 1 マスに
//    24 通り）かで点を付ける。模様の表はここだけで使うので、codes を替えれば別の模様の組でも動く
// 4. 良いものを、かたまりの真ん中（読めた模様の片寄りを直す）に合わせ直し、いちばん点の高いものを返す
// 向きは格子の 24 通りのどれか（格子はどれも同じ形なので、当てはめ（Lattice.swift）はどれから始めてもよい）。経緯と数字は docs/history.md の
// 「枠なし 3×3・1/4 のキューブを 1 コマだけで探す」
import Foundation

public struct PatternFindOptions {
    /// 模様の 1 マスの大きさ（マスの間隔 = 1）
    public var cell = 6.7 / 3 / 19.05
    /// 青い面（ID 45〜53）は、模様の暗いマスを白で刷ってある
    public var whiteOnBlue = true
    /// 答えにする点の下限（模様が合ったマスの数にほぼ等しい。斜めのマスは軽い）
    public var minScore = 2.5
    /// この点に届かなければ、L 字の 3 つからも探す
    public var enough = 4.0
    /// 位置のずれ（マスの間隔 = 1）を点から引くときの重み
    public var offWeight = 30.0
    /// 写ったマスの間隔の範囲（画素）
    public var pitch = 30.0...160.0
    public init() {}
}

public struct PatternFound {
    public var pose: LatticePose
    /// 斜めの重みを付けた点
    public var score: Double
    /// 模様が合ったマス
    public var slots: [Int]
}

public final class PatternFinder {
    public var options: PatternFindOptions
    private typealias V = SIMD3<Double>
    private struct Pose { var x: V, y: V, z: V, t: V // x・y・z は R の列
        @inline(__always) func rot(_ v: V) -> V { x * v.x + y * v.y + z * v.z }
    }
    private struct Slot { var c: V, n: V, a: V, b: V }
    private struct Blob { var x: Double, y: Double, size: Double, white: Bool }
    private struct Seen { var score = 0.0; var mask: UInt64 = 0; var code = [UInt16](repeating: 0, count: 54) }

    private let slots: [Slot]
    // ありえる模様: [マス * 1024 + 白い模様なら 512 + 刷ったマスのビット] = 2 合う・1 1 ビット違い
    private var legal = [UInt8](repeating: 0, count: 54 * 1024)
    private var bare = [Bool](repeating: false, count: 54) // 枠なしの模様が来るマス
    private var gray: [UInt8] = []
    private var half: [UInt8] = []
    private var buf: [UInt8] = [] // かたまりを拾う作業場
    private var tmp: [UInt8] = []
    private var w = 0, h = 0
    private var f = 1.0, cx = 0.0, cy = 0.0
    private var ring: [(Double, Double)] = []

    /// codes: ID ごとの符号（ビット r*3+c、1 = 面の色のまま）。nil の ID は枠なしではない（その種類のマスは見ない）
    public init(codes: [Int?], options: PatternFindOptions = PatternFindOptions()) {
        self.options = options
        let v = { (a: [Double]) in V(a[0], a[1], a[2]) }
        let k = 1 / MARKER_SIDE
        slots = SLOTS.map { s in
            let b = s.corners[0].map(v)
            return Slot(c: v(s.c), n: v(s.n), a: (b[1] - b[0]) * k, b: (b[3] - b[0]) * k)
        }
        for Q in LATTICE_ORIENTATIONS {
            let q = Q.map(Double.init)
            for id in 0..<54 {
                guard let code = codes[id] else { continue }
                let c = v(mulRV(q, SLOTS[id].c)), n = v(mulRV(q, SLOTS[id].n))
                guard let s = slots.firstIndex(where: { Self.len($0.c - c) < 1e-6 && Self.len($0.n - n) < 1e-6 }) else { continue }
                let r = { (a: V) in v(mulRV(q, [a.x, a.y, a.z])) }
                let a = r(slots[id].a), b = r(slots[id].b)
                var ink = 0
                for bit in 0..<9 where (code >> bit) & 1 == 0 {
                    let p = a * Double(bit % 3 - 1) + b * Double(bit / 3 - 1)
                    ink |= 1 << (Int(Self.dot(p, slots[s].a).rounded()) + 1 + 3 * (Int(Self.dot(p, slots[s].b).rounded()) + 1))
                }
                let at = s * 1024 + (options.whiteOnBlue && id >= 45 ? 512 : 0)
                legal[at + ink] = 2
                bare[s] = true
                for bit in 0..<9 where legal[at + (ink ^ (1 << bit))] == 0 { legal[at + (ink ^ (1 << bit))] = 1 }
            }
        }
        // 模様の外側（となりのマスにかからない所）を一回り
        let r = min(0.4, max(0.33, options.cell * 1.5 + 0.12))
        for k in 0..<4 {
            for e in [-1.0, -0.5, 0, 0.5] {
                let a = e * r
                ring.append(k == 0 ? (a, -r) : k == 1 ? (r, a) : k == 2 ? (-a, r) : (-r, -a))
            }
        }
    }

    @inline(__always) private static func dot(_ a: V, _ b: V) -> Double { a.x * b.x + a.y * b.y + a.z * b.z }
    @inline(__always) private static func len(_ a: V) -> Double { dot(a, a).squareRoot() }
    @inline(__always) private static func cross(_ a: V, _ b: V) -> V { V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x) }

    /// 1 コマから探す。cam は当てはめの座標のカメラ。rotated: 当てはめの (x, y) = 画像の (高さ − 1 − y', x')（PatternReader.read と同じ。横のバッファを縦に直す）
    public func find(_ img: PixelImage, _ cam: LatticeCamera, rotated: Bool = false) -> PatternFound? {
        w = img.width & ~1
        h = img.height & ~1
        f = cam.f
        (cx, cy) = rotated ? (cam.cy, Double(img.height - 1) - cam.cx) : (cam.cx, cam.cy)
        if gray.count != w * h { gray = [UInt8](repeating: 0, count: w * h); half = [UInt8](repeating: 0, count: w * h / 4); tmp = [UInt8](repeating: 0, count: w) }
        gray.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: w, region: Region(x: 0, y: 0, w: w, h: h)) }
        shrink()
        let blobs = self.blobs()
        guard blobs.count >= 4 else { return nil }
        var best = search(blobs, corners: 4)
        if best == nil || best!.1.score < options.enough, let b = search(blobs, corners: 3), best == nil || b.1.score > best!.1.score { best = b }
        guard let (p, s) = best, s.score >= options.minScore else { return nil }
        var R = [p.x.x, p.y.x, p.z.x, p.x.y, p.y.y, p.z.y, p.x.z, p.y.z, p.z.z], t = [p.t.x, p.t.y, p.t.z]
        if rotated { // 画像の (u, v) → 当てはめの (−v, u)
            R = [-R[3], -R[4], -R[5], R[0], R[1], R[2], R[6], R[7], R[8]]
            t = [-t[1], t[0], t[2]]
        }
        return PatternFound(pose: LatticePose(R: orthonormal(R), t: t), score: s.score, slots: (0..<54).filter { s.mask >> UInt64($0) & 1 == 1 })
    }

    // ---- 1. かたまり ----

    private func shrink() {
        let W = w, hw = w / 2, hh = h / 2
        gray.withUnsafeBufferPointer { g in half.withUnsafeMutableBufferPointer { o in
            for y in 0..<hh {
                let a = g.baseAddress! + 2 * y * W, b = a + W, d = o.baseAddress! + y * hw
                for x in 0..<hw { d[x] = UInt8(truncatingIfNeeded: (UInt16(a[2 * x]) &+ UInt16(a[2 * x + 1]) &+ UInt16(b[2 * x]) &+ UInt16(b[2 * x + 1]) &+ 2) &>> 2) }
            }
        } }
    }

    /// 幅 2r + 1 の四角の中の最大（up）・最小を buf に（元も buf）。2 倍ずつ広げる
    private func spread(_ W: Int, _ H: Int, _ r: Int, up: Bool) {
        if up { spread(W, H, r) { $0 > $1 ? $0 : $1 } } else { spread(W, H, r) { $0 < $1 ? $0 : $1 } }
    }

    @inline(__always) private func spread(_ W: Int, _ H: Int, _ r: Int, _ pick: (UInt8, UInt8) -> UInt8) {
        let full = 2 * r + 1
        buf.withUnsafeMutableBufferPointer { ap in tmp.withUnsafeMutableBufferPointer { bp in
            let a = ap.baseAddress!, b = bp.baseAddress!
            // 横: 1 行ずつ。t[x] = 元の x ..< x + n（はみ出す所は縁まで）
            for y in 0..<H {
                let t = a + y * W
                var n = 1
                while n < full {
                    let d = min(n, full - n)
                    // 先の画素を読んで手前に書くので、行の中で上書きしてよい
                    for x in 0..<(W - d) { b[x] = pick(t[x], t[x + d]) }
                    let e = t[W - 1]
                    for x in (W - d)..<W { b[x] = pick(t[x], e) }
                    t.update(from: b, count: W)
                    n += d
                }
                b.update(from: t, count: W)
                (t + r).update(from: b, count: W - r)
                for x in 0..<r { t[x] = b[0] }
            }
            // 縦: 行ごとまとめて
            var n = 1
            while n < full {
                let d = min(n, full - n)
                for y in 0..<H {
                    let p = a + y * W, q = a + min(y + d, H - 1) * W
                    if p == q { continue }
                    for x in 0..<W { p[x] = pick(p[x], q[x]) }
                }
                n += d
            }
            for y in stride(from: H - 1, to: 0, by: -1) { (a + y * W).update(from: a + max(0, y - r) * W, count: W) }
        } }
    }

    private func blobs() -> [Blob] {
        let W = w / 2, H = h / 2
        var out: [Blob] = []
        for white in options.whiteOnBlue ? [false, true] : [false] {
            for (r, join) in [(9, 1), (14, 2)] {
                buf = half
                spread(W, H, r, up: !white)
                spread(W, H, r, up: white)
                half.withUnsafeBufferPointer { hp in buf.withUnsafeMutableBufferPointer { cp in
                    let g = hp.baseAddress!, c = cp.baseAddress!
                    if white { for i in 0..<(W * H) { c[i] = g[i] > c[i] &+ min(28, 255 &- c[i]) ? 1 : 0 } } else { for i in 0..<(W * H) { c[i] = c[i] > g[i] &+ min(28, 255 &- g[i]) ? 1 : 0 } }
                } }
                spread(W, H, join, up: true)
                spread(W, H, join, up: false)
                gather(W, H, 2 * r + 3, white, &out)
            }
        }
        // 同じ所のものは大きい方
        out.sort { $0.size > $1.size }
        var keep: [Blob] = []
        for b in out where !keep.contains(where: { q in let d = max(5, 0.45 * q.size); return (b.x - q.x) * (b.x - q.x) + (b.y - q.y) * (b.y - q.y) < d * d }) {
            keep.append(b)
            if keep.count == 64 { break }
        }
        return keep
    }

    private func gather(_ W: Int, _ H: Int, _ big: Int, _ white: Bool, _ out: inout [Blob]) {
        var stack: [Int] = []
        buf.withUnsafeMutableBufferPointer { mp in
            let m = mp.baseAddress!
            for i in 0..<W { m[i] = 0; m[(H - 1) * W + i] = 0 }
            for y in 0..<H { m[y * W] = 0; m[y * W + W - 1] = 0 }
            let near = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]
            let raw = UnsafeRawPointer(m)
            var i0 = 0
            while i0 < W * H {
                if i0 + 8 <= W * H, raw.loadUnaligned(fromByteOffset: i0, as: UInt64.self) == 0 { i0 += 8; continue }
                if m[i0] == 0 { i0 += 1; continue }
                m[i0] = 0
                stack.append(i0)
                var x0 = W, x1 = 0, y0 = H, y1 = 0, n = 0
                while let i = stack.popLast() {
                    let x = i % W, y = i / W
                    n += 1
                    x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                    for d in near where m[i + d] != 0 {
                        m[i + d] = 0
                        stack.append(i + d)
                    }
                }
                let s = max(x1 - x0, y1 - y0) + 1
                if n < 5 || s > big { continue }
                // 半分の画像のマス i の真ん中 = 元の 2i + 0.5
                let b = Blob(x: Double(x0 + x1) + 0.5, y: Double(y0 + y1) + 0.5, size: Double(2 * s), white: white)
                if alone(b) { out.append(b) }
            }
        }
    }

    /// まわりの輪が一色に近いか
    private func alone(_ b: Blob) -> Bool {
        for r in [13.0, 18, 24] where r > b.size * 0.4 {
            var v: [Int] = []
            for k in 0..<16 {
                let a = Double(k) * .pi / 8
                v.append(Int(half[min(h / 2 - 1, max(0, Int((b.y + r * sin(a)) / 2))) * (w / 2) + min(w / 2 - 1, max(0, Int((b.x + r * cos(a)) / 2)))]))
            }
            v.sort()
            if v.filter({ abs($0 - v[8]) < 30 }).count >= 11 { return true }
        }
        return false
    }

    // ---- 2. 姿勢の候補 ----

    private func search(_ B: [Blob], corners: Int) -> (Pose, Seen)? {
        var hyp: [Pose] = []
        var used = Set<Int>()
        for i in 0..<B.count {
            let near = (0..<B.count).filter { $0 != i }.map { j in (j, hypot(B[j].x - B[i].x, B[j].y - B[i].y)) }
                .filter { $0.1 > options.pitch.lowerBound * 0.4 && $0.1 < options.pitch.upperBound }.sorted { $0.1 < $1.1 }.prefix(corners == 4 ? 8 : 6)
            for (a, p) in near.enumerated() { for q in near.dropFirst(a + 1) {
                var (j, k) = (p.0, q.0)
                let ux = B[j].x - B[i].x, uy = B[j].y - B[i].y, vx = B[k].x - B[i].x, vy = B[k].y - B[i].y
                let cr = ux * vy - uy * vx, L = max(p.1, q.1)
                if abs(cr) < 0.3 * p.1 * q.1 || L > (corners == 4 ? 3 : 2.2) * min(p.1, q.1) { continue }
                var x = B[j].x + vx, y = B[j].y + vy
                if corners == 4 {
                    var m = -1, e = 0.3 * L
                    for z in 0..<B.count { let d = hypot(B[z].x - x, B[z].y - y); if d < e { e = d; m = z } }
                    if m < 0 || m == i || m == j || m == k { continue }
                    let key = [i, j, k, m].sorted().reduce(0) { $0 * 64 + $1 }
                    if !used.insert(key).inserted { continue }
                    (x, y) = (B[m].x, B[m].y)
                }
                if cr < 0 { swap(&j, &k) }
                quad((B[i].x, B[i].y), (B[j].x, B[j].y), (x, y), (B[k].x, B[k].y), &hyp)
            } }
        }
        if hyp.isEmpty { return nil }
        return pick(B, hyp)
    }

    /// 1 辺 1 の正方形の 4 点 → 姿勢（傾きの裏返しも）× その 2×2 が面のどこか
    private func quad(_ p0: (Double, Double), _ p1: (Double, Double), _ p2: (Double, Double), _ p3: (Double, Double), _ out: inout [Pose]) {
        // 1 マスの向き 2 本の写り。4 点の遠近の差は、かたまりの真ん中の片寄り（最大 0.12 マス）より小さいので使わない
        let ux = (p1.0 - p0.0 + p2.0 - p3.0) / 2, uy = (p1.1 - p0.1 + p2.1 - p3.1) / 2
        let vx = (p3.0 - p0.0 + p2.0 - p1.0) / 2, vy = (p3.1 - p0.1 + p2.1 - p1.1) / 2
        // s·(行 1) = (ux, vx, e)・s·(行 2) = (uy, vy, g) が直交で同じ長さになる e・g。符号が逆の 2 つ = 傾きの裏返し
        let C = -(ux * uy + vx * vy), D = uy * uy + vy * vy - ux * ux - vx * vx
        let root = (D * D + 4 * C * C).squareRoot(), e = max(0, (D + root) / 2).squareRoot(), g = max(0, (root - D) / 2).squareRoot() * (C < 0 ? -1 : 1)
        let pitch = (ux * ux + vx * vx + e * e).squareRoot()
        if !options.pitch.contains(pitch) { return }
        // 真ん中の見える向き。まっすぐ前からの写りとして求めた向きを、そちらへ回す
        let ray = V(((p0.0 + p1.0 + p2.0 + p3.0) / 4 - cx) / f, ((p0.1 + p1.1 + p2.1 + p3.1) / 4 - cy) / f, 1), mid = ray * (f / pitch)
        let to = ray / Self.len(ray), ax = Self.cross(V(0, 0, 1), to), k1 = 1 / (1 + to.z)
        let aim = { (v: V) in v + Self.cross(ax, v) + Self.cross(ax, Self.cross(ax, v)) * k1 }
        let s = slots[0], sn = Self.cross(s.a, s.b)
        for sg in e + abs(g) < 0.05 * pitch ? [1.0] : [1.0, -1.0] {
            let r1 = V(ux, vx, sg * e) / pitch, r2 = V(uy, vy, sg * g) / pitch, r3 = Self.cross(r1, r2)
            let px = aim(V(r1.x, r2.x, r3.x)), py = aim(V(r1.y, r2.y, r3.y)), pn = aim(V(r1.z, r2.z, r3.z))
            let col = { (e: V) in px * Self.dot(s.a, e) + py * Self.dot(s.b, e) + pn * Self.dot(sn, e) }
            let R = Pose(x: col(V(1, 0, 0)), y: col(V(0, 1, 0)), z: col(V(0, 0, 1)), t: V(0, 0, 0))
            if Self.dot(R.rot(s.n), mid) >= 0 { continue }
            for k in [0, 1, 3, 4] {
                var p = R
                p.t = mid - R.rot(slots[k].c + (s.a + s.b) * 0.5)
                out.append(p)
            }
        }
    }

    /// 1 つの面だけでは見分けにくい、傾きを裏返した姿勢（at のまわり。t は入れない）
    private static func flip(_ p: Pose, _ n: V, _ at: V) -> Pose? {
        let a = p.rot(n), v = at / len(at), b = v * (2 * dot(a, v)) - a
        let ax = cross(a, b), s = len(ax), c = dot(a, b)
        if s < 0.05 { return nil }
        let u = ax / s
        let turn = { (e: V) in e * c + cross(u, e) * s + u * (dot(u, e) * (1 - c)) }
        return Pose(x: turn(p.x), y: turn(p.y), z: turn(p.z), t: p.t)
    }

    // ---- 3. 点を付ける ----

    /// rough: 半分の画像で、模様が合わなくても「一色に浮いた模様」なら点にする（姿勢がまだ粗いとき）
    private func look(_ p: Pose, rough: Bool) -> Seen {
        var out = Seen()
        let cell = options.cell
        let W = rough ? w / 2 : w, H = rough ? h / 2 : h, k = rough ? 0.5 : 1.0, o = rough ? 0.25 : 0.5
        (rough ? half : gray).withUnsafeBufferPointer { g in
            withUnsafeTemporaryAllocation(of: UInt8.self, capacity: 16) { v in
                for s in 0..<54 where bare[s] {
                    let sl = slots[s], c = p.rot(sl.c) + p.t, n = p.rot(sl.n)
                    let cos = -Self.dot(n, c) / Self.len(c)
                    if cos < 0.3 || c.z < 1 { continue }
                    let wt = min(cos, 0.7) / 0.7
                    // マスの中は一次で近似する（奥行きの差は 1 マスで数 % まで）
                    let a = p.rot(sl.a), b = p.rot(sl.b), z = f / c.z * k
                    let ux = c.x / c.z, uy = c.y / c.z
                    let x0 = (cx + f * ux) * k + o, y0 = (cy + f * uy) * k + o
                    let ax = (a.x - ux * a.z) * z, ay = (a.y - uy * a.z) * z, bx = (b.x - ux * b.z) * z, by = (b.y - uy * b.z) * z
                    let e = 0.42 * (abs(ax) + abs(bx) + abs(ay) + abs(by)) + 2
                    if x0 < e || y0 < e || x0 > Double(W) - e || y0 > Double(H) - e { continue }
                    @inline(__always) func at(_ u: Double, _ w: Double) -> UInt8 { g[Int(y0 + u * ay + w * by) * W + Int(x0 + u * ax + w * bx)] }
                    // まわりの 16 点（小さい順に並べる）
                    for i in 0..<16 {
                        let q = at(ring[i].0, ring[i].1)
                        var j = i
                        while j > 0 && v[j - 1] > q { v[j] = v[j - 1]; j -= 1 }
                        v[j] = q
                    }
                    let m = (Int(v[7]) + Int(v[8])) / 2
                    var same = 0
                    for i in 0..<16 where abs(Int(v[i]) - m) < 26 { same += 1 }
                    var inner: (Int, Int, Int, Int, Int, Int, Int, Int, Int) = (0, 0, 0, 0, 0, 0, 0, 0, 0)
                    var lo = 255, hi = 0
                    withUnsafeMutableBytes(of: &inner) { raw in
                        let q = raw.bindMemory(to: Int.self)
                        for i in 0..<9 {
                            q[i] = Int(at(Double(i % 3 - 1) * cell, Double(i / 3 - 1) * cell))
                            lo = min(lo, q[i])
                            hi = max(hi, q[i])
                        }
                    }
                    let white = options.whiteOnBlue && hi - m > m - lo
                    let gap = white ? hi - m : m - lo
                    var code = 0
                    if gap > max(16, m / 6) {
                        let th = white ? (m + hi) / 2 : (m + lo) / 2
                        withUnsafeBytes(of: &inner) { raw in
                            let q = raw.bindMemory(to: Int.self)
                            for i in 0..<9 where white ? q[i] > th : q[i] < th { code |= 1 << i }
                        }
                    }
                    let one = same >= 13 && code != 0
                    let fits = one ? legal[s * 1024 + (white ? 512 : 0) + code] : 0
                    out.code[s] = UInt16(code)
                    if fits == 2 { out.mask |= 1 << UInt64(s) }
                    if rough {
                        out.score += one ? wt * (fits == 2 ? 1.5 : fits == 1 ? 1.2 : 1) : -wt * (same >= 13 ? 0.6 : 0.35)
                    } else { out.score += wt * (fits == 2 ? 1 : fits == 1 ? 0.4 : one ? -0.5 : -0.3) }
                }
            }
        }
        return out
    }

    // ---- 4. 選んで合わせ直す ----

    private func pick(_ B: [Blob], _ hyp: [Pose]) -> (Pose, Seen)? {
        let order = hyp.map { look($0, rough: true).score }.enumerated().sorted { $0.element > $1.element }
        // もう見た姿勢（24 通りの向きの違いは同じとみる: マスの真ん中が全部近い）か
        func fresh(_ p: Pose, _ seen: inout [[V]]) -> Bool {
            let c = [0, 1, 2, 3, 4, 5].map { p.rot(slots[$0 * 9 + 4].c) + p.t }
            for s in seen where c.allSatisfy({ a in s.contains { Self.len(a - $0) < 0.25 } }) { return false }
            seen.append(c)
            return true
        }
        var tried: [[V]] = [], kept: [[V]] = []
        var cand: [(Pose, Double)] = []
        for (i, _) in order.prefix(150) {
            if cand.count >= 24 { break }
            guard fresh(hyp[i], &tried), let p = settle(B, hyp[i], [0.35, 0.28, 0.2]), fresh(p, &kept) else { continue }
            cand.append((p, look(p, rough: true).score))
        }
        if cand.isEmpty { return nil }
        cand.sort { $0.1 > $1.1 }
        var pool: [(Pose, Seen, Double)] = [] // 最後は、合わせたかたまりとのずれ（マスの間隔 = 1。合わせ直していないものは大きめ）
        for (n, c) in cand.enumerated() {
            pool.append((c.0, look(c.0, rough: false), 0.08))
            if n >= 8 { continue }
            // 1 列ずれ・傾きの裏返し・少しのずれも比べる
            for d in [V(1, 0, 0), V(-1, 0, 0), V(0, 1, 0), V(0, -1, 0), V(0, 0, 1), V(0, 0, -1)] {
                var p = c.0
                p.t += p.rot(d)
                if let q = settle(B, p, [0.25, 0.2]) { pool.append((q, look(q, rough: false), 0.08)) }
            }
            for dx in [-0.1, 0, 0.1] { for dy in [-0.1, 0, 0.1] where dx != 0 || dy != 0 {
                var p = c.0
                p.t += V(dx, dy, 0)
                pool.append((p, look(p, rough: false), 0.08))
            } }
        }
        // 1 面だけのときの傾きの裏返しは、模様の点では差が付かないので、位置のずれの小さい方
        let rank = { (c: (Pose, Seen, Double)) in c.1.score - self.options.offWeight * c.2 }
        for _ in 0..<2 {
            pool.sort { rank($0) > rank($1) }
            for (p, s, _) in pool.prefix(10) {
                if let (q, e) = recenter(B, p, s) { pool.append((q, look(q, rough: false), e)) }
                // 合っているのが 1 面だけなら、裏返しも
                let on = (0..<54).filter { s.mask >> UInt64($0) & 1 == 1 }
                if on.count >= 4, on.allSatisfy({ $0 / 9 == on[0] / 9 }) {
                    let mid = on.reduce(V(0, 0, 0)) { $0 + slots[$1].c } / Double(on.count)
                    let at = p.rot(mid) + p.t
                    if var q = Self.flip(p, slots[on[0]].n, at) {
                        q.t = at - q.rot(mid)
                        if let (r, e) = recenter(B, q, s) { pool.append((r, look(r, rough: false), e)) }
                    }
                }
            }
        }
        return pool.max { rank($0) < rank($1) }.map { ($0.0, $0.1) }
    }

    /// マスの真ん中を、近いかたまりに合わせる
    private func settle(_ B: [Blob], _ p0: Pose, _ tol: [Double]) -> Pose? {
        var p = p0
        for k in tol {
            var X: [V] = [], uv: [(Double, Double)] = []
            for s in slots {
                let c = p.rot(s.c) + p.t
                if c.z < 1 || -Self.dot(p.rot(s.n), c) < 0.2 * Self.len(c) { continue }
                let x = cx + f * c.x / c.z, y = cy + f * c.y / c.z
                if let b = nearest(B, x, y, k * f / p.t.z) { X.append(s.c); uv.append((b.x, b.y)) }
            }
            if X.count < 5 { return nil }
            guard let q = solve(p, X, uv) else { return nil }
            p = q
        }
        return p
    }

    /// 模様が合ったマスで、模様の片寄りを直した真ん中に合わせる
    private func recenter(_ B: [Blob], _ p: Pose, _ s: Seen) -> (Pose, Double)? {
        var X: [V] = [], uv: [(Double, Double)] = []
        for k in 0..<54 where s.mask >> UInt64(k) & 1 == 1 {
            let sl = slots[k]
            var x0 = 2, x1 = -2, y0 = 2, y1 = -2
            for b in 0..<9 where s.code[k] >> UInt16(b) & 1 == 1 {
                x0 = min(x0, b % 3 - 1); x1 = max(x1, b % 3 - 1); y0 = min(y0, b / 3 - 1); y1 = max(y1, b / 3 - 1)
            }
            let q = sl.c + (sl.a * Double(x0 + x1) + sl.b * Double(y0 + y1)) * (options.cell / 2)
            let c = p.rot(q) + p.t
            if let b = nearest(B, cx + f * c.x / c.z, cy + f * c.y / c.z, 0.16 * f / p.t.z) { X.append(q); uv.append((b.x, b.y)) }
        }
        guard X.count >= 4, let q = solve(p, X, uv) else { return nil }
        var e = 0.0
        for (k, x) in X.enumerated() {
            let c = q.rot(x) + q.t, dx = cx + f * c.x / c.z - uv[k].0, dy = cy + f * c.y / c.z - uv[k].1
            e += dx * dx + dy * dy
        }
        return (q, (e / Double(X.count)).squareRoot() * q.t.z / f)
    }

    @inline(__always) private func nearest(_ B: [Blob], _ x: Double, _ y: Double, _ r: Double) -> Blob? {
        var d = r * r
        var out: Blob?
        for b in B { let e = (b.x - x) * (b.x - x) + (b.y - y) * (b.y - y); if e < d { d = e; out = b } }
        return out
    }

    /// 点の位置の差の二乗の和を小さくする（ガウス・ニュートン）
    private func solve(_ p0: Pose, _ X: [V], _ uv: [(Double, Double)]) -> Pose? {
        var p = p0
        for _ in 0..<4 {
            var A = [[Double]](repeating: [Double](repeating: 0, count: 6), count: 6), g = [Double](repeating: 0, count: 6)
            for i in 0..<6 { A[i][i] = 1e-6 * f * f }
            for (k, x) in X.enumerated() {
                let r = p.rot(x), c = r + p.t, z = 1 / c.z
                let u = V(f * z, 0, -f * c.x * z * z), v = V(0, f * z, -f * c.y * z * z)
                let ru = Self.cross(r, u), rv = Self.cross(r, v)
                let J = [[ru.x, ru.y, ru.z, u.x, u.y, u.z], [rv.x, rv.y, rv.z, v.x, v.y, v.z]]
                let e = [uv[k].0 - cx - f * c.x * z, uv[k].1 - cy - f * c.y * z]
                for a in 0..<2 { for i in 0..<6 {
                    g[i] += J[a][i] * e[a]
                    for j in 0..<6 { A[i][j] += J[a][i] * J[a][j] }
                } }
            }
            guard let d = solveLin(A, g) else { return nil }
            let a = expRot([d[0], d[1], d[2]])
            let turn = { (e: V) in V(a[0] * e.x + a[1] * e.y + a[2] * e.z, a[3] * e.x + a[4] * e.y + a[5] * e.z, a[6] * e.x + a[7] * e.y + a[8] * e.z) }
            p = Pose(x: turn(p.x), y: turn(p.y), z: turn(p.z), t: p.t + V(d[3], d[4], d[5]))
            if !(p.t.z > 1) || !options.pitch.contains(f / p.t.z) { return nil }
            if d.allSatisfy({ abs($0) < 1e-4 }) { break }
        }
        return p
    }
}
