// 枠なしのシールの「貼った位置を覚える」間だけ使う読み。ふだんの読み（PatternRead.swift）は決まった角度の見本とだけ比べるので、ばらばらの角度に
// 貼ったシールは、覚えるまで読めない。ここでは、揃えたキューブを見せてもらい（どのマスにどのシールがあるかが分かる）、角度を限らずに比べる。
// 出すのは、写ったままの四隅（枠ありのシールの読みと同じ形）。位置と角度の表は、枠ありと同じく src/track/shape/placement.ts が決める
import Foundation

public final class PatternLearner {
    /// 当てはめの答えの代わり（覚える間は当てはめないので、いつも「見失っている」）。辺がはっきり見えたコマは、pose に本体の形から決めた姿勢（BodyEdge）
    public private(set) var out = LatticeOut(t: 0)
    private let codes: [Int]
    private let bare: [Bool]
    private let cell: Double
    private let finder: PatternFinder
    // マスを写し取る点: MM ごとに N × N（真ん中がマスの真ん中）。見本は真ん中の M × M
    private static let MM = 0.5 / 19.05, N = 31, M = 21, TURNS = 36
    private static let CLEAR: Float = 1.35 // 2 番目の向きは、合わない分がこの何倍より多いこと
    private static let mask: [Bool] = (0..<(M * M)).map { let x = Double($0 % M) - Double(M / 2), y = Double($0 / M) - Double(M / 2); return x * x + y * y <= 110 }
    private var prints: [[Float]?] // ID・角度（10° おき）ごとの見本（平均 0・大きさ 1）
    private var heart: [(x: Double, y: Double)] = [] // 模様の真ん中から見た、黒いマスの重心
    private let folds: [Int] // 90° の何分の 1 か回しても同じ模様か（1・2・4）
    /// ids[q][s]: 揃ったキューブが、姿勢の 24 通りのうち q だけ回して当てはまっているとき、マス s にあるシール
    private let ids: [[Int]]

    private var gray: [UInt8] = []
    private var W = 0, H = 0, rotated = false
    private var last: (t: Double, pose: LatticePose)?
    private var before: (t: Double, pose: LatticePose)?
    private var tried = -1e9
    public private(set) var sizes: [Double] = [] // 本体の大きさ（BodyEdge.HALF が 1）
    private var missed = 0
    // ID ごと・角度ごとの、合い方の合計
    private var votes = [Float](repeating: 0, count: 54 * TURNS)
    private var count = [Int](repeating: 0, count: 54)
    private var turn = [Double?](repeating: nil, count: 54)

    /// ids: 枠のない ID（ほかは枠ありのマーカーとして読めたものをそのまま渡す）。cell: 模様の 1 マスの大きさ（マスの間隔 = 1）
    public init(ids bareIds: [Int], codes: [Int] = BARE54_CODES, cell: Double) {
        self.codes = codes
        self.cell = cell
        bare = (0..<54).map { bareIds.contains($0) }
        finder = PatternFinder(ids: bareIds, codes: codes, cell: cell, any: true)
        prints = [[Float]?](repeating: nil, count: 54 * PatternLearner.TURNS)
        folds = codes.map { c in
            let r = PatternLearner.quarter(c), h = PatternLearner.quarter(r)
            return r == c ? 4 : h == c ? 2 : 1
        }
        for c in codes {
            let dark = (0..<9).filter { (c >> $0) & 1 == 0 }, n = Double(max(1, dark.count))
            heart.append((dark.reduce(0) { $0 + Double($1 % 3 - 1) } * cell / n, dark.reduce(0) { $0 + Double($1 / 3 - 1) } * cell / n))
        }
        ids = LATTICE_ORIENTATIONS.map { q in
            let q = q.map(Double.init)
            var at = [Int](repeating: -1, count: 54)
            for id in 0..<54 {
                let n = mulRV(q, SLOTS[id].n), p = mulRV(q, SLOTS[id].pos.map(Double.init))
                at[(0..<54).first { SLOTS[$0].n == n && SLOTS[$0].pos.map(Double.init) == p }!] = id
            }
            return at
        }
    }

    /// センターだけ枠あり（centers: false）か、全部枠なし（true）
    public convenience init(centers: Bool, codes: [Int] = BARE54_CODES, cell: Double) { self.init(ids: (0..<54).filter { centers || markerKind($0) != 2 }, codes: codes, cell: cell) }

    /// 3×3 の符号を時計回りに 90° 回す
    private static func quarter(_ c: Int) -> Int {
        var out = 0
        for r in 0..<3 { for k in 0..<3 where (c >> (r * 3 + k)) & 1 == 1 { out |= 1 << (k * 3 + 2 - r) } }
        return out
    }

    private func print(_ id: Int, _ k: Int) -> [Float] {
        let at = id * PatternLearner.TURNS + k
        if let p = prints[at] { return p }
        let M = PatternLearner.M, a = Double(k) * 2 * Double.pi / Double(PatternLearner.TURNS), cs = cos(a), sn = sin(a)
        var p = [Float](repeating: 0, count: M * M)
        for j in 0..<M { for i in 0..<M where PatternLearner.mask[j * M + i] {
            for dy in -1...1 { for dx in -1...1 {
                let x = (Double(i - M / 2) + Double(dx) / 2) * PatternLearner.MM, y = (Double(j - M / 2) + Double(dy) / 2) * PatternLearner.MM
                let c = Int(((cs * x + sn * y) / cell + 1.5).rounded(.down)), r = Int(((cs * y - sn * x) / cell + 1.5).rounded(.down))
                if c >= 0 && c < 3 && r >= 0 && r < 3 && (codes[id] >> (r * 3 + c)) & 1 == 0 { p[j * M + i] += (dx == 0 ? 2 : 1) * (dy == 0 ? 2 : 1) }
            } }
        } }
        let n = Float(PatternLearner.mask.filter { $0 }.count), m = p.reduce(0, +) / n
        for i in 0..<p.count { p[i] = PatternLearner.mask[i] ? p[i] - m : 0 }
        let l = p.reduce(0) { $0 + $1 * $1 }.squareRoot()
        for i in 0..<p.count { p[i] /= l }
        prints[at] = p
        return p
    }

    // ---- マス 1 つ ----

    /// v: N × N の明るさ。(x, y): 模様のかたまりの重心（マスの間隔 = 1）
    private typealias Look = (v: [Float], x: Double, y: Double)
    /// dark: 黒い模様として見たとき。white: 白い模様として見たとき（青い面）
    private typealias Patch = (dark: Look?, white: Look?)

    @inline(__always) private func sample(_ g: UnsafePointer<UInt8>, _ x: Double, _ y: Double) -> Float {
        let (u, v) = rotated ? (y, Double(H - 1) - x) : (x, y)
        let i = min(max(Int(u), 0), W - 2), j = min(max(Int(v), 0), H - 2)
        let a = Float(min(max(u - Double(i), 0), 1)), b = Float(min(max(v - Double(j), 0), 1))
        let p = g + j * W + i, q = p + W
        return (Float(p[0]) * (1 - a) + Float(p[1]) * a) * (1 - b) + (Float(q[0]) * (1 - a) + Float(q[1]) * a) * b
    }

    private func patch(_ pl: PatternReader.Plane) -> Patch {
        let N = PatternLearner.N, MM = PatternLearner.MM, c = N / 2
        var v = [Float](repeating: 0, count: N * N)
        gray.withUnsafeBufferPointer { g in
            for j in 0..<N { for i in 0..<N {
                let (x, y) = pl.at(Double(i - c) * MM, Double(j - c) * MM)
                v[j * N + i] = sample(g.baseAddress!, x, y)
            } }
        }
        // 模様の地の明るさは、シールの真ん中の 5mm 四方から取る（刷った色は、本体の色と違うことがある）。まわりの本体が地より明るい（white: 暗い）ときは、地の明るさにそろえる
        let all = v.sorted(), n = all.count, half = 5
        let mid = (-half...half).flatMap { j in (-half...half).map { v[(c + j) * N + c + $0] } }.sorted()
        func look(_ white: Bool) -> Look? {
            let ground = white ? mid[mid.count / 8] : mid[mid.count - 1 - mid.count / 8], ink = white ? all[n - 1 - n / 40] : all[n / 40]
            if abs(ground - ink) < 25 { return nil }
            let v = v.map { white ? max($0, ground) : min($0, ground) }, edge = (ground + ink) / 2
            var x = 0.0, y = 0.0, r = 14.5
            for _ in 0..<4 {
                var (n, sx, sy) = (0.0, 0.0, 0.0)
                for j in 0..<N { for i in 0..<N where white ? v[j * N + i] > edge : v[j * N + i] < edge {
                    let dx = Double(i - c) - x, dy = Double(j - c) - y
                    if dx * dx + dy * dy > r * r { continue }
                    n += 1; sx += dx; sy += dy
                } }
                if n < 20 { return nil }
                x += sx / n
                y += sy / n
                r = 10
            }
            return (v, x * MM, y * MM)
        }
        return (look(false), look(true))
    }

    /// 見本 (id, k) との合い方（相関の 2 乗）。(x, y) = 模様の真ん中（点の数。マスの真ん中から）
    private func match(_ v: [Float], _ id: Int, _ k: Int, _ x: Int, _ y: Int) -> Float {
        let N = PatternLearner.N, M = PatternLearner.M, x0 = N / 2 + x - M / 2, y0 = N / 2 + y - M / 2
        if x0 < 0 || y0 < 0 || x0 + M > N || y0 + M > N { return 0 }
        let p = print(id, k)
        var d: Float = 0, m: Float = 0, q: Float = 0, n: Float = 0
        p.withUnsafeBufferPointer { p in v.withUnsafeBufferPointer { v in PatternLearner.mask.withUnsafeBufferPointer { mask in
            for j in 0..<M { for i in 0..<M where mask[j * M + i] {
                let a = v[(y0 + j) * N + x0 + i]
                d += a * p[j * M + i]
                m += a
                q += a * a
                n += 1
            } }
        } } }
        // 黒い模様は負・青い面の白い模様は正
        if (d > 0) != (id >= 45) { return 0 }
        return d * d / max(1, q - m * m / n + 4 * n)
    }

    /// いちばん合う角度。turns: 角度ごとの合い方も入れる
    private func best(_ p: Patch, _ id: Int, turns: UnsafeMutablePointer<Float>? = nil) -> (fit: Float, k: Int, x: Int, y: Int) {
        var top = (fit: Float(0), k: 0, x: 0, y: 0)
        guard let b = id >= 45 ? p.white : p.dark else { return top }
        let n = PatternLearner.TURNS / folds[id]
        for k in 0..<n {
            let a = Double(k) * 2 * Double.pi / Double(PatternLearner.TURNS), cs = cos(a), sn = sin(a)
            let x = Int(((b.x - cs * heart[id].x + sn * heart[id].y) / PatternLearner.MM).rounded()), y = Int(((b.y - sn * heart[id].x - cs * heart[id].y) / PatternLearner.MM).rounded())
            var f = match(b.v, id, k, x, y), at = (x, y)
            if turns != nil {
                for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let g = match(b.v, id, k, x + dx, y + dy)
                    if g > f { (f, at) = (g, (x + dx, y + dy)) }
                }
            }
            turns?[k] = f
            if f > top.fit { top = (f, k, at.0, at.1) }
        }
        return top
    }

    // ---- 1 コマ ----

    /// 見えるマス（正面に近いもの）
    private func shown(_ cam: LatticeCamera, _ p: LatticePose) -> [(s: Int, plane: PatternReader.Plane)] {
        let w = Double(rotated ? H : W), h = Double(rotated ? W : H)
        return (0..<54).compactMap { s in
            let n = mulRV(p.R, SLOTS[s].n), c = mulRV(p.R, SLOTS[s].c), q = (0..<3).map { c[$0] + p.t[$0] }
            if -(n[0] * q[0] + n[1] * q[1] + n[2] * q[2]) / (q[0] * q[0] + q[1] * q[1] + q[2] * q[2]).squareRoot() < 0.42 { return nil }
            let pl = PatternReader.plane(s, cam, p, nil), (u, v) = pl.at(0, 0), r = 0.6 * cam.f / q[2]
            return u < r || v < r || u > w - r || v > h - r ? nil : (s, pl)
        }
    }

    /// 揃ったキューブの、24 通りのどの向きか。どれかがほかよりはっきり合うときだけ
    private func settle(_ see: [(s: Int, plane: PatternReader.Plane)], _ got: [Patch]) -> Int? {
        var fit = [Float](repeating: -1, count: 54 * 54)
        let sum = ids.map { at -> Float in
            var (a, n) = (Float(0), Float(0))
            for (i, q) in see.enumerated() where bare[at[q.s]] {
                let id = at[q.s]
                if fit[q.s * 54 + id] < 0 { fit[q.s * 54 + id] = best(got[i], id).fit }
                a += fit[q.s * 54 + id]
                n += 1
            }
            return n < 8 ? 0 : a / n
        }
        // 合い方の差でなく、合わない分（1 − 合い方）の比で比べる。カメラのぼけで違う模様も似て見え、差は縮むため（本物の動画で 0.09。塗り替えた動画は 0.22）
        let o = sum.indices.sorted { sum[$0] > sum[$1] }, (top, second) = (sum[o[0]], sum[o[1]])
        return top > 0.5 && 1 - second > PatternLearner.CLEAR * (1 - top) ? o[0] : nil
    }

    /// 揃ったキューブの姿勢 p で、見えるシールの真ん中と合い方を取り、姿勢を合わせ直す
    private func look(_ cam: LatticeCamera, _ p: LatticePose) -> (pose: LatticePose, hits: [(id: Int, patch: Patch, plane: PatternReader.Plane)])? {
        let see = shown(cam, p).filter { bare[$0.s] }
        if see.count < 6 { return nil }
        var hits: [(id: Int, patch: Patch, plane: PatternReader.Plane)] = [], pts: [(s: Int, u: Double, v: Double)] = []
        for q in see {
            let a = patch(q.plane), b = best(a, q.s)
            if b.fit < 0.65 { continue }
            hits.append((q.s, a, q.plane))
            let (u, v) = q.plane.at(Double(b.x) * PatternLearner.MM, Double(b.y) * PatternLearner.MM)
            pts.append((q.s, u, v))
        }
        if hits.count < 5 || 2 * hits.count < see.count { return nil }
        guard let r = PatternLearner.fit(pts, cam, p) else { return nil }
        return (r, hits)
    }

    /// 揃ったキューブを見せている 1 コマ。戻り: 読めたシールの、写ったままの四隅（印刷の左上から。大きさは今のシール）
    public func step(_ t: Double, _ image: PixelImage, _ cam: LatticeCamera, _ markers: [LatticeMarker], rotated: Bool = false) -> [LatticeMarker] {
        out = LatticeOut(t: t)
        // 角度を限らずに比べるのは重いので、間を空ける
        if t - tried < 30 { return [] }
        tried = t
        var img = image
        img.blue = false
        (W, H, self.rotated) = (img.width, img.height, rotated)
        if gray.count != W * H { gray = [UInt8](repeating: 0, count: W * H) }
        gray.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: W, region: Region(x: 0, y: 0, w: W, h: H)) }

        var got: (pose: LatticePose, hits: [(id: Int, patch: Patch, plane: PatternReader.Plane)])?
        if let l = last, t - l.t < 300 {
            got = look(cam, l.pose)
            if let b = before, l.t - b.t < 150 {
                let k = (t - l.t) / (l.t - b.t), a = look(cam, LatticePose(R: orthonormal((0..<9).map { l.pose.R[$0] + k * (l.pose.R[$0] - b.pose.R[$0]) }), t: (0..<3).map { l.pose.t[$0] + k * (l.pose.t[$0] - b.pose.t[$0]) }))
                if (a?.hits.count ?? 0) > (got?.hits.count ?? 0) { got = a }
            }
        }
        if got == nil {
            // 見失ってすぐなら、前の大きさと場所の近くから
            var poses: [LatticePose] = []
            if let l = last, t - l.t < 3000 {
                let q = l.pose.t, k = cam.f / q[2]
                poses = finder.poses(img, cam, pitch: k, near: (cam.cx + k * q[0], cam.cy + k * q[1]), rotated: rotated)
            }
            if poses.isEmpty || missed % 3 == 2 { poses += finder.poses(img, cam, pitch: nil, near: nil, rotated: rotated) }
            missed += 1
            for p in poses {
                let see = shown(cam, p)
                if see.count < 9 { continue }
                guard let q = settle(see, see.map { patch($0.plane) }) else { continue }
                got = look(cam, LatticePose(R: mulRR(p.R, LATTICE_ORIENTATIONS[q].map(Double.init)), t: p.t))
                if got != nil { break }
            }
        }
        guard let g = got else {
            before = nil
            return []
        }
        missed = 0
        before = last
        last = (t, g.pose)
        var ms = markers.filter { !bare[$0.id] }
        for h in g.hits { if let m = read(h.id, h.patch, h.plane) { ms.append(m) } }
        if ms.isEmpty { return ms }
        // キューブの大きさは変わらないので、何コマか測った真ん中の値に決めてから、姿勢を出す
        if sizes.count < 60, let a = BodyEdge.fit(image, cam, g.pose, size: nil, rotated: rotated) { sizes.append(a.size) }
        if sizes.count >= 10, let a = BodyEdge.fit(image, cam, g.pose, size: sizes.sorted()[sizes.count / 2], rotated: rotated) {
            out.pose = a.pose
        }
        return ms
    }

    /// 角度を多数決で決めて（似た見え方の角度と、コマごとに入れ替わらないように）、その近くで細かく合わせる
    private func read(_ id: Int, _ p: Patch, _ pl: PatternReader.Plane) -> LatticeMarker? {
        let T = PatternLearner.TURNS, n = T / folds[id]
        votes.withUnsafeMutableBufferPointer { v in
            var f = [Float](repeating: 0, count: T)
            f.withUnsafeMutableBufferPointer { _ = best(p, id, turns: $0.baseAddress!) }
            for k in 0..<n { v[id * T + k] += f[k] }
        }
        count[id] += 1
        let v = votes[(id * T)..<(id * T + n)].map { $0 / Float(count[id]) }
        let top = v.indices.max { v[$0] < v[$1] }!
        let away = { (k: Int) -> Int in let d = abs(k - top); return min(d, n - d) }
        let second = v.indices.filter { away($0) > 3 }.map { v[$0] }.max() ?? 0
        if count[id] < 3 || v[top] < 0.6 || v[top] - second < 0.05 { return nil }
        // 多数決の角度の前後 20° と、上下左右の 1 点で、いちばん合う所
        guard let b = id >= 45 ? p.white : p.dark else { return nil }
        var m = (fit: Float(0), k: 0, x: 0, y: 0)
        for d in -2...2 {
            let k = top + d, a = Double(k) * 2 * Double.pi / Double(T), cs = cos(a), sn = sin(a)
            let x = Int(((b.x - cs * heart[id].x + sn * heart[id].y) / PatternLearner.MM).rounded()), y = Int(((b.y - sn * heart[id].x - cs * heart[id].y) / PatternLearner.MM).rounded())
            for dy in -1...1 { for dx in -1...1 {
                let f = match(b.v, id, ((k % T) + T) % T, x + dx, y + dy)
                if f > m.fit { m = (f, k, x + dx, y + dy) }
            } }
        }
        if m.fit < 0.7 { return nil }
        // 角度・横・縦それぞれ、前後の合い方から放物線で
        let mid = { (a: Float, c: Float) -> Double in let q = a + c - 2 * m.fit; return q < 0 ? Double(min(0.5, max(-0.5, (a - c) / (2 * q)))) : 0 }
        let at = { (k: Int, x: Int, y: Int) in self.match(b.v, id, ((k % T) + T) % T, x, y) }
        var a = (Double(m.k) + mid(at(m.k - 1, m.x, m.y), at(m.k + 1, m.x, m.y))) * 2 * Double.pi / Double(T)
        let x = (Double(m.x) + mid(at(m.k, m.x - 1, m.y), at(m.k, m.x + 1, m.y))) * PatternLearner.MM
        let y = (Double(m.y) + mid(at(m.k, m.x, m.y - 1), at(m.k, m.x, m.y + 1))) * PatternLearner.MM
        // 回しても同じ模様は、いつも同じ答えに（はじめは 0 に近い方）
        let fold = 2 * Double.pi / Double(folds[id])
        a -= fold * ((a - (turn[id] ?? 0)) / fold).rounded()
        if turn[id] == nil { turn[id] = a }
        let h = MARKER_SIDE / 2, cs = cos(a), sn = sin(a)
        var c: [Double] = []
        for (u, v) in [(-h, -h), (h, -h), (h, h), (-h, h)] {
            let q = pl.at(x + cs * u - sn * v, y + sn * u + cs * v)
            c += [q.0, q.1]
        }
        var side = 0.0
        for k in 0..<4 { side += hypot(c[(2 * k + 2) % 8] - c[2 * k], c[(2 * k + 3) % 8] - c[2 * k + 1]) / 4 }
        return LatticeMarker(id: id, corners: c, side: side)
    }

    /// 模様の真ん中とマスの真ん中を合わせる（ガウス・ニュートン 4 回。大きく外れたものは弱く）
    private static func fit(_ pts: [(s: Int, u: Double, v: Double)], _ cam: LatticeCamera, _ from: LatticePose) -> LatticePose? {
        var p = from
        for _ in 0..<4 {
            var A = [[Double]](repeating: [Double](repeating: 0, count: 6), count: 6), g = [Double](repeating: 0, count: 6)
            for q in pts {
                let c = mulRV(p.R, SLOTS[q.s].c), z = c[2] + p.t[2], k = cam.f / z, xn = (c[0] + p.t[0]) / z, yn = (c[1] + p.t[1]) / z
                let ju: [Double] = [-k * xn * c[1], k * (c[2] + xn * c[0]), -k * c[1], k, 0, -k * xn]
                let jv: [Double] = [-k * (c[2] + yn * c[1]), k * yn * c[0], k * c[0], 0, k, -k * yn]
                let eu = q.u - cam.cx - k * (c[0] + p.t[0]), ev = q.v - cam.cy - k * (c[1] + p.t[1])
                let w = 1 / (1 + (eu * eu + ev * ev) / (0.01 * k * k))
                for i in 0..<6 {
                    for j in 0..<6 { A[i][j] += w * (ju[i] * ju[j] + jv[i] * jv[j]) }
                    g[i] += w * (ju[i] * eu + jv[i] * ev)
                }
            }
            for i in 0..<6 { A[i][i] *= 1.0001 }
            guard let d = solveLin(A, g) else { return nil }
            p = LatticePose(R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), p.R)), t: [p.t[0] + d[3], p.t[1] + d[4], p.t[2] + d[5]])
            if !(p.t[2] > 4 && p.t[2] < 60) { return nil }
        }
        return p
    }
}
