// 枠なしのシールで見失ったときに、前の姿勢に頼らず 1 コマから姿勢の候補を出す（PatternRead.swift の PatternFollower が使う）。
// 明るい一色の中の小さな黒いかたまり（= 模様。青い面では暗い中の白いかたまり）を拾い、向きを総当たりして、いちばん多くのマスの真ん中とそろう姿勢を選ぶ。
// ここでは番号を見ない。答えが正しいかは、その姿勢で模様が読めるか（ピースの向きまで合うか）で確かめる
import Foundation

final class PatternFinder {
    /// 模様の一辺（マスの間隔 = 1）
    private let side: Double
    private var full: [UInt8] = []
    private var g: [UInt8] = [], a: [UInt8] = [], b: [UInt8] = []
    private var label: [Bool] = []
    private var stack: [Int32] = []

    init(side: Double) { self.side = side }

    struct Blob { var x: Double, y: Double, size: Double }

    /// 姿勢の候補（良い順）。pitch: 分かっていれば、前に見えていたマスの間隔（画素）
    func poses(_ image: PixelImage, _ cam: LatticeCamera, pitch: Double?, near: (x: Double, y: Double)?, rotated: Bool, keep: Int = 6) -> [LatticePose] {
        var img = image
        img.blue = false
        var blobs: [Blob] = []
        // 間隔が分からなければ、2 つの大きさで拾う
        for p in pitch.map({ [$0] }) ?? [44, 88] { blobs += find(img, p, blobs) }
        if rotated {
            let bh = Double(img.height - 1)
            blobs = blobs.map { Blob(x: bh - $0.y, y: $0.x, size: $0.size) }
        }
        if let n = near { blobs.sort { hypot($0.x - n.x, $0.y - n.y) < hypot($1.x - n.x, $1.y - n.y) } }
        return pick(Array(blobs.prefix(60)), cam, pitch, keep)
    }

    // ---- かたまり ----

    /// 幅 2r + 1 の最大（min なら最小）を横と縦に
    private func spread(_ src: inout [UInt8], _ tmp: inout [UInt8], _ w: Int, _ h: Int, _ r: Int, min lo: Bool) {
        // 窓を倍々に広げる: k 個の最大 → 2k 個の最大
        func pass(_ s: UnsafeMutablePointer<UInt8>, _ t: UnsafeMutablePointer<UInt8>, _ stride: Int) {
            // stride = 1: 横、stride = w: 縦。t[i] = s[i ..< i + 窓] の最大
            let n = w * h, want = 2 * r + 1
            var have = 1
            memcpy(t, s, n)
            while have < want {
                let step = Swift.min(have, want - have), d = step * stride
                let m = n - d
                if lo { for i in 0..<m { t[i] = Swift.min(t[i], t[i + d]) } } else { for i in 0..<m { t[i] = Swift.max(t[i], t[i + d]) } }
                have += step
            }
            // 真ん中をそろえる
            let d = r * stride
            memmove(s + d, t, n - d)
            for i in 0..<d { s[i] = t[0] }
        }
        src.withUnsafeMutableBufferPointer { s in tmp.withUnsafeMutableBufferPointer { t in
            pass(s.baseAddress!, t.baseAddress!, 1)
            pass(s.baseAddress!, t.baseAddress!, w)
        } }
    }

    /// 模様くらいの大きさのかたまり（明るい所に囲まれた暗い所・暗い所に囲まれた明るい所）
    private func find(_ img: PixelImage, _ pitch: Double, _ had: [Blob]) -> [Blob] {
        let W = img.width & ~1, H = img.height & ~1, w = W / 2, h = H / 2, n = w * h
        if full.count != W * H {
            full = [UInt8](repeating: 0, count: W * H)
            g = [UInt8](repeating: 0, count: n)
            a = g
            b = g
            label = [Bool](repeating: false, count: n)
        }
        full.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: W, region: Region(x: 0, y: 0, w: W, h: H)) }
        full.withUnsafeBufferPointer { f in g.withUnsafeMutableBufferPointer { g in
            for y in 0..<h {
                let p = f.baseAddress! + 2 * y * W, q = p + W, o = g.baseAddress! + y * w
                for x in 0..<w {
                    let up = UInt16(p[2 * x]) + UInt16(p[2 * x + 1]), down = UInt16(q[2 * x]) + UInt16(q[2 * x + 1])
                    o[x] = UInt8(truncatingIfNeeded: (up + down + 2) >> 2)
                }
            }
        } }
        let s = pitch / 2 * side // 模様の一辺（1/2 の画像の画素）
        let r = max(3, Int((s * 0.75).rounded(.up)))
        // 黒い模様と、青い面の白い模様
        return blobs(w, h, s, r, dark: true, had) + blobs(w, h, s, r, dark: false, had)
    }

    private func blobs(_ w: Int, _ h: Int, _ s: Double, _ r: Int, dark: Bool, _ had: [Blob]) -> [Blob] {
        let n = w * h
        a.withUnsafeMutableBufferPointer { t in g.withUnsafeBufferPointer { _ = memcpy(t.baseAddress!, $0.baseAddress!, n) } }
        spread(&a, &b, w, h, r, min: !dark)
        spread(&a, &b, w, h, r, min: dark)
        if dark { for i in 0..<n { a[i] = a[i] > g[i] && a[i] - g[i] > 28 ? 1 : 0 } } else { for i in 0..<n { a[i] = g[i] > a[i] && g[i] - a[i] > 50 ? 1 : 0 } }
        // 模様の中のすき間を埋める
        let c = max(1, Int(s / 6))
        spread(&a, &b, w, h, c, min: false)
        spread(&a, &b, w, h, c, min: true)
        var out: [Blob] = []
        for i in 0..<n { label[i] = false }
        for y in 2..<(h - 2) { for x in 2..<(w - 2) where a[y * w + x] != 0 && !label[y * w + x] {
            stack.removeAll(keepingCapacity: true)
            stack.append(Int32(y * w + x))
            label[y * w + x] = true
            var (x0, y0, x1, y1, area) = (x, y, x, y, 0)
            while let q = stack.popLast() {
                let qx = Int(q) % w, qy = Int(q) / w
                area += 1
                x0 = min(x0, qx); x1 = max(x1, qx); y0 = min(y0, qy); y1 = max(y1, qy)
                if qx < 1 || qy < 1 || qx > w - 2 || qy > h - 2 { continue }
                for dy in -1...1 { for dx in -1...1 {
                    let j = (qy + dy) * w + qx + dx
                    if a[j] != 0 && !label[j] {
                        label[j] = true
                        stack.append(Int32(j))
                    }
                } }
            }
            let long = Double(max(x1 - x0, y1 - y0) + 1), short = Double(min(x1 - x0, y1 - y0) + 1)
            if long > 1.7 * s || long < 0.45 * s || short < 2 || Double(area) < 0.12 * s * s { continue }
            let bl = Blob(x: Double(x0 + x1) + 0.5, y: Double(y0 + y1) + 0.5, size: 2 * long)
            if had.contains(where: { hypot($0.x - bl.x, $0.y - bl.y) < 0.6 * max($0.size, bl.size) }) { continue }
            out.append(bl)
        } }
        return out
    }

    // ---- 並び → 姿勢 ----

    /// 試す向き（およそ 11° おき。キューブの 24 通りの向きの違いを除いた分）
    private static let turns: [[Double]] = {
        var out: [[Double]] = []
        let n = 11000
        for i in 0..<n {
            // らせんに並べた四元数（Alexa の super-Fibonacci）。向きの空間をほぼ均等に覆う
            let s = (Double(i) + 0.5) / Double(n), a = 2 * Double.pi * Double(i) / 2.0.squareRoot(), b = 2 * Double.pi * Double(i) / 1.533751168755204288118041413
            let r = s.squareRoot(), q = (1 - s).squareRoot()
            let x = r * sin(a), y = r * cos(a), z = q * sin(b), w = q * cos(b)
            // 24 通りのうち、何も回さないのがいちばん近いものだけ
            let v = [abs(x), abs(y), abs(z), abs(w)].sorted(by: >)
            if abs(w) < v[0] - 1e-12 || abs(w) < (v[0] + v[1]) / 2.0.squareRoot() || abs(w) < (v[0] + v[1] + v[2] + v[3]) / 2 { continue }
            out.append([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
                        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)])
        }
        return out
    }()

    /// 向きごとに「かたまり − マスの真ん中」を投票して、いちばん多くのマスがそろう場所を探す（どのマスが見えていてもよい）
    private func pick(_ B: [Blob], _ cam: LatticeCamera, _ pitch: Double?, _ keep: Int) -> [LatticePose] {
        if B.count < 4 { return [] }
        var hyp: [(pose: LatticePose, score: Double)] = []
        var most: Float = 0
        let G = 64 // 投票の面（1 マスの間隔 = 4 目。はみ出しは折り返す）
        var votes = [Float](repeating: 0, count: G * G)
        for pit in pitch.map({ [$0 * 0.88, $0, $0 * 1.14] }) ?? [26, 32, 39, 48, 59, 72, 88, 108] {
            let z = cam.f / pit
            for R in PatternFinder.turns {
                for i in 0..<votes.count { votes[i] = 0 }
                let see = shown(LatticeCamera(f: cam.f, cx: 0, cy: 0), LatticePose(R: R, t: [0, 0, z]))
                var top: Float = 0, at = 0
                for q in see {
                    let w = Float(min(1, q.cos / 0.7)) / 4
                    for b in B {
                        // となりの 4 目にまたがって入れる
                        let gx = Int(((b.x - q.u) / pit * 4).rounded(.down)), gy = Int(((b.y - q.v) / pit * 4).rounded(.down))
                        for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                            let k = ((gy + dy) & (G - 1)) * G + ((gx + dx) & (G - 1))
                            votes[k] += w
                            if votes[k] > top { (top, at) = (votes[k], k) }
                        }
                    }
                }
                if top < 0.6 * most { continue }
                most = max(most, top)
                // いちばん多い所に入れたかたまりから、場所を平均で決める
                var sx = 0.0, sy = 0.0, n = 0.0
                for q in see { for b in B {
                    let gx = Int(((b.x - q.u) / pit * 4).rounded(.down)), gy = Int(((b.y - q.v) / pit * 4).rounded(.down))
                    if ((at % G) - gx) & (G - 1) > 1 || ((at / G) - gy) & (G - 1) > 1 { continue }
                    if n > 0 && hypot(b.x - q.u - sx / n, b.y - q.v - sy / n) > pit { continue }
                    sx += b.x - q.u
                    sy += b.y - q.v
                    n += 1
                } }
                if n < 4 { continue }
                hyp.append((LatticePose(R: R, t: [(sx / n - cam.cx) * z / cam.f, (sy / n - cam.cy) * z / cam.f, z]), Double(top)))
            }
        }
        hyp.sort { $0.score > $1.score }
        // 上から合わせ直して、同じ置き方（24 通りの向きの違い）を除く
        var out: [(pose: LatticePose, score: Double, at: [Double])] = []
        for h in hyp.prefix(60) {
            guard let p = fit(B, cam, h.pose) else { continue }
            let s = score(B, cam, p, 0.15), at = centers(p)
            if s < 1 || out.contains(where: { near($0.at, at) }) { continue }
            out.append((p, s, at))
        }
        return out.sorted { $0.score > $1.score }.prefix(keep).map(\.pose)
    }

    private func near(_ a: [Double], _ b: [Double]) -> Bool {
        for i in 0..<a.count where abs(a[i] - b[i]) > 0.2 { return false }
        return true
    }

    /// 向きの 24 通りの違いによらない、マスの置き方の目印（面の真ん中 6 つをカメラの座標で並べたもの）
    private func centers(_ p: LatticePose) -> [Double] {
        let key = { (q: [Double]) -> Double in q[0] + 1.37 * q[1] + 0.71 * q[2] }
        let faces = (0..<6).map { mulRV(p.R, SLOTS[$0 * 9 + 4].c) }.sorted { key($0) < key($1) }
        return faces.flatMap { [$0[0] + p.t[0], $0[1] + p.t[1], $0[2] + p.t[2]] }
    }

    /// いちばん近いかたまり
    @inline(__always) private func nearest(_ B: [Blob], _ x: Double, _ y: Double) -> (k: Int, d: Double) {
        var k = 0, best = Double.infinity
        for i in 0..<B.count {
            let dx = B[i].x - x, dy = B[i].y - y, d = dx * dx + dy * dy
            if d < best { (k, best) = (i, d) }
        }
        return (k, best.squareRoot())
    }

    /// 見えるはずのマスの真ん中（画像）と、正面を向いている度合い
    private func shown(_ cam: LatticeCamera, _ p: LatticePose) -> [(s: Int, u: Double, v: Double, cos: Double)] {
        var out: [(s: Int, u: Double, v: Double, cos: Double)] = []
        out.reserveCapacity(27)
        for f in 0..<6 {
            let n = mulRV(p.R, SLOTS[f * 9].n)
            for s in (f * 9)..<(f * 9 + 9) {
                let c = mulRV(p.R, SLOTS[s].c), x = c[0] + p.t[0], y = c[1] + p.t[1], z = c[2] + p.t[2]
                let cos = -(n[0] * x + n[1] * y + n[2] * z) / (x * x + y * y + z * z).squareRoot()
                if cos < 0.25 { continue }
                out.append((s, cam.cx + cam.f * x / z, cam.cy + cam.f * y / z, cos))
            }
        }
        return out
    }

    /// マスの真ん中の近くにかたまりがあれば足し、なければ引く
    private func score(_ B: [Blob], _ cam: LatticeCamera, _ p: LatticePose, _ tol: Double) -> Double {
        let r = tol * cam.f / p.t[2]
        var s = 0.0
        for q in shown(cam, p) {
            let w = min(1, q.cos / 0.7)
            let d = nearest(B, q.u, q.v).d / r
            s += d < 1 ? w * (1 - 0.5 * d * d) : -0.35 * w
        }
        return s
    }

    /// かたまりの真ん中とマスの真ん中を合わせる（ガウス・ニュートン 3 回）
    private func fit(_ B: [Blob], _ cam: LatticeCamera, _ from: LatticePose) -> LatticePose? {
        var p = from
        for it in 0..<3 {
            let r = [0.35, 0.24, 0.16][it] * cam.f / p.t[2]
            var A = [[Double]](repeating: [Double](repeating: 0, count: 6), count: 6), g = [Double](repeating: 0, count: 6)
            var hit = 0
            for q in shown(cam, p) {
                let (bi, d) = nearest(B, q.u, q.v)
                if d > r { continue }
                let b = B[bi]
                hit += 1
                let c = mulRV(p.R, SLOTS[q.s].c), z = c[2] + p.t[2], k = cam.f / z
                let xn = (c[0] + p.t[0]) / z, yn = (c[1] + p.t[1]) / z
                // カメラの座標の微小な回し w（左から掛ける）と動き
                let ju: [Double] = [-k * xn * c[1], k * (c[2] + xn * c[0]), -k * c[1], k, 0, -k * xn]
                let jv: [Double] = [-k * (c[2] + yn * c[1]), k * yn * c[0], k * c[0], 0, k, -k * yn]
                let eu = b.x - q.u, ev = b.y - q.v
                for i in 0..<6 {
                    for j in 0..<6 { A[i][j] += ju[i] * ju[j] + jv[i] * jv[j] }
                    g[i] += ju[i] * eu + jv[i] * ev
                }
            }
            if hit < 4 { return nil }
            for i in 0..<6 { A[i][i] *= 1.0001 }
            guard let d = solveLin(A, g) else { return nil }
            p = LatticePose(R: orthonormal(mulRR(expRot([d[0], d[1], d[2]]), p.R)), t: [p.t[0] + d[3], p.t[1] + d[4], p.t[2] + d[5]])
            if !(p.t[2] > 4 && p.t[2] < 60) { return nil }
        }
        return p
    }
}
