// キューブ本体の、面の外側の四角（となりの面との境目と輪郭）から姿勢を決める。「貼った位置を覚える」間だけ使う。
// シールどうしの並びから決めた姿勢は、1 つの面のシールがそろって同じ向きにずれていると、その分だけ傾く。本体の形はシールの貼り方によらない
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

struct BodyEdge {
    /// 面の真ん中から辺までの長さ（マスの間隔 = 1）: 面どうしの境目・輪郭（角の丸みの分だけ内側。56mm のキューブの動画 4 本で測った値）
    static let HALF: (crease: Double, rim: Double) = (crease: 1.476, rim: 1.462)
    /// 1 本の辺で見る所（辺の真ん中から）
    static let ALONG = [-1.3, -1, -0.7, -0.3, 0, 0.3, 0.7, 1, 1.3]
    /// 使えた点の数と、そのうち線に合った割合の下限
    static let POINTS = 24, GOOD = 0.7

    /// シールから決めた姿勢 from の近くで合わせ直す。
    /// size: 本体の大きさ（HALF が 1）。分からなければ nil: 遠さはシールの間隔で決めたまま、大きさの方を決める。
    /// はっきり見える辺が足りなければ nil
    static func fit(_ img: PixelImage, _ cam: LatticeCamera, _ from: LatticePose, size known: Double?, rotated: Bool) -> (pose: LatticePose, size: Double)? {
        let W = Double(rotated ? img.height : img.width), H = Double(rotated ? img.width : img.height), bh = Double(img.height - 1)
        @inline(__always) func rgb(_ x: Double, _ y: Double) -> SIMD3<Float> {
            let (u, v) = rotated ? (y, bh - x) : (x, y)
            let c = img.rgb(Int(u.rounded()), Int(v.rounded()))
            return SIMD3(Float(c.r), Float(c.g), Float(c.b))
        }
        var pose = from, size = known ?? 1
        for reach in [0.12, 0.08, 0.06, 0.06, 0.06] {
            let R = pose.R, t = pose.t, px = cam.f / t[2]
            let h = max(4, Int(reach * px))
            var rows: [(j: [Double], o: Double)] = []
            // 面の見え方（法線と視線の cos）。下の番号は 軸 × 2 + (＋側なら 1)
            let see = (0..<6).map { k -> Double in
                let s = k & 1 == 1 ? 1.0 : -1.0, a = k / 2, n = (0..<3).map { R[$0 * 3 + a] * s }, c = (0..<3).map { n[$0] * 1.5 + t[$0] }
                return -(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).squareRoot()
            }
            for f in 0..<6 { for g in (f + 1)..<6 where f / 2 != g / 2 {
                let (sf, sg) = (see[f] > 0.12, see[g] > 0.12)
                // 片方だけ見える辺が輪郭。ほとんど真横の面は、見えているかどうかが決まらないので使わない
                if !sf && !sg || (sf != sg && min(see[f], see[g]) > 0) { continue }
                let half = size * (sf && sg ? HALF.crease : HALF.rim), along = 3 - f / 2 - g / 2
                // 大きさが変わると、辺は 2 つの面の向きに動く
                let w = (0..<3).map { r -> Double in
                    let a = R[r * 3 + f / 2], b = R[r * 3 + g / 2]
                    return half * ((f & 1 == 1 ? a : -a) + (g & 1 == 1 ? b : -b))
                }
                for u in ALONG {
                    var X = [0.0, 0.0, 0.0]
                    X[f / 2] = f & 1 == 1 ? half : -half
                    X[g / 2] = g & 1 == 1 ? half : -half
                    X[along] = u
                    let r = mulRV(R, X), z = r[2] + t[2], x = cam.cx + cam.f * (r[0] + t[0]) / z, y = cam.cy + cam.f * (r[1] + t[1]) / z
                    let d = (0..<3).map { R[$0 * 3 + along] }
                    var dx = d[0] - (r[0] + t[0]) / z * d[2], dy = d[1] - (r[1] + t[1]) / z * d[2]
                    let l = hypot(dx, dy)
                    if l < 1e-6 { continue }
                    dx /= l
                    dy /= l
                    let (nx, ny) = (-dy, dx), far = Double(h + 5)
                    if x < far || y < far || x > W - 1 - far || y > H - 1 - far { continue }
                    // 辺を横切る色の並び（辺に沿って 5 画素ならす）と、その変わり方
                    let v = (-(h + 2)...(h + 2)).map { k -> SIMD3<Float> in
                        var s = SIMD3<Float>()
                        for e in -2...2 { s += rgb(x + Double(k) * nx + Double(e) * dx, y + Double(k) * ny + Double(e) * dy) }
                        return s / 5
                    }
                    let c = (0...(2 * h)).map { i -> Float in let q = v[i + 4] - v[i]; return abs(q.x) + abs(q.y) + abs(q.z) }
                    // いちばん近い山（強さだけで選ぶと、大きいシールのふちに引かれる）
                    let edge = max(40, 0.4 * c.max()!)
                    guard let i = (1..<(2 * h)).filter({ c[$0] > edge && c[$0] >= c[$0 - 1] && c[$0] > c[$0 + 1] }).min(by: { abs($0 - h) < abs($1 - h) }) else { continue }
                    let bend = c[i - 1] - 2 * c[i] + c[i + 1]
                    let o = Double(i - h) + (bend < 0 ? Double((c[i - 1] - c[i + 1]) / (2 * bend)) : 0)
                    // 姿勢を少し動かしたときの、点の横切る向きの動き
                    let k = cam.f / z, gx = nx * k, gy = ny * k, gz = -(nx * (x - cam.cx) + ny * (y - cam.cy)) / z
                    rows.append(([r[1] * gz - r[2] * gy, r[2] * gx - r[0] * gz, r[0] * gy - r[1] * gx, gx, gy, known == nil ? w[0] * gx + w[1] * gy + w[2] * gz : gz], o))
                }
            } }
            if rows.count < POINTS { return nil }
            var s = [Double](repeating: 0, count: 6)
            let rest = { (q: (j: [Double], o: Double)) in q.o - zip(q.j, s).reduce(0) { $0 + $1.0 * $1.1 } }
            for _ in 0..<10 {
                let e = rows.map(rest), wide = 2 * max(0.35, 1.48 * e.map(abs).sorted()[e.count / 2])
                var A = [[Double]](repeating: [Double](repeating: 0, count: 6), count: 6), b = [Double](repeating: 0, count: 6)
                for (n, q) in rows.enumerated() {
                    let a = 1 + (e[n] / wide) * (e[n] / wide), w = 1 / (a * a)
                    for i in 0..<6 {
                        for j in 0..<6 { A[i][j] += w * q.j[i] * q.j[j] }
                        b[i] += w * q.j[i] * q.o
                    }
                }
                for i in 0..<6 { A[i][i] += 1e-3 }
                guard let x = solveLin(A, b) else { return nil }
                s = x
            }
            let good = rows.filter { abs(rest($0)) < max(1.5, 0.03 * px) }.count
            pose = LatticePose(R: orthonormal(mulRR(expRot([s[0], s[1], s[2]]), pose.R)), t: [t[0] + s[3], t[1] + s[4], t[2] + (known == nil ? 0 : s[5])])
            if known == nil { size *= 1 + s[5] }
            if Double(good) < GOOD * Double(rows.count) || abs(size - 1) > 0.06 { return nil }
        }
        return (pose, size)
    }
}
