// 枠なしのシール（3×3 の模様だけ）を読む。枠がないと画像の中から探せないので、当てはめの続き（前のコマまでの姿勢と、回っている層）から
// 「このコマではここに写るはず」のマスを決め、そこだけを見る。
// - ピースはマスに決まった向きでしか入らないので、比べる見本は 1 マスに 24 通り（角どうし・辺どうし）だけ
// - ぶれは、前のコマからの動きの分だけ見本もぼかして比べる
// - 読めた場所は模様そのものの位置から決める（予測のまま返さない。層の回し始めを見つけるのは、このずれ）
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

public struct PatternOptions {
    /// 模様の 1 マスの大きさ（マスの間隔 = 1）
    public var cell = 6.7 / 3 / 19.05
    /// 予測した場所からどこまで探すか（模様の 1 マスの 1/3 が 1）
    public var reach = 5
    /// 見本と写りの合い方（相関の 2 乗）の下限と、2 番目の ID とのもっともらしさ（resolve）の差の下限
    public var fit = 0.8
    public var margin = 0.7
    /// 予測から離れた答えの減点（点の数の 2 乗に掛ける）
    public var far = 0.003
    /// 明るい所と暗い所の差の下限
    public var contrast = 10.0
    /// 露光がコマの間隔に占める割合（ぶれの長さ）
    public var shutter = 0.7
    /// 青い面は、模様の暗いマスを白で刷ってある
    public var whiteOnBlue = true
    public init() {}
}

/// 読めた模様（マス s・ID・真ん中の画像の点）。again: 少し前にも、そのマスで同じ ID が読めた
struct PatternSpot { var s: Int, id: Int, u: Double, v: Double, again = false }

public final class PatternReader {
    public var options: PatternOptions
    /// 枠のない ID
    public let ids: [Int]
    let codes: [Int]
    /// シールの貼った位置（LiveDetector.placement と同じ形）
    private let placement: [Double]?
    var placed: Bool { placement != nil }
    // マスの種類ごとの ID・マスごとの見本（SUB 倍に細かい 5×5 マスの暗さ）
    private var idsOf: [[Int]] = [[], [], []]
    private var looks: [[(id: Int, rot: Int)]] = [] // マスごとの、比べる ID と、そのマスにあるときの印刷の向き（0〜3）
    static let SUB = 3
    /// 1 点おきに探したときの合い方がこれより低ければ、ない（指・別のもの）
    static let rough: Float = 0.5
    // 1 マスの作業場（作り直さない）
    private var pts = [Float](repeating: 0, count: 48 * 48) // 写した点（行の幅 48）
    private var box = [Float](repeating: 0, count: 48 * 48) // 点を模様の 1 マス（SUB × SUB）ずつ足したもの
    private var T = [SIMD8<Float>](repeating: SIMD8(), count: 24 * 4)
    private var norm = [Float](repeating: 0, count: 24)
    private var most = [Float](repeating: 0, count: 24)
    private var sign = [Float](repeating: 0, count: 24)
    private var spotOf = [(dx: Int, dy: Int, contrast: Float)](repeating: (0, 0, 0), count: 24)
    /// マス s に looks[s][ci] があるとき、同じピースのほかのマスに来る ID の、そのマスの looks での番号
    private var mates: [[(s: Int, ci: [Int])]] = []
    private let proj = SlotProj()
    private let before = SlotProj()
    /// 調べる用: 最後の read で比べたマス（マス・一番の ID・合い方・2 番との差・明暗の差）
    public var trace: [(slot: Int, id: Int, fit: Double, margin: Double, contrast: Double, shift: Double)] = []
    /// 最後の read で見たマスと、そのうち読めたマス
    private(set) var looked: [Int] = []
    private(set) var spots: [PatternSpot] = []

    public init(ids: [Int], codes: [Int] = UNIQUE54_CODES, options: PatternOptions = PatternOptions(), placement: [Double]? = nil) {
        self.ids = ids
        self.codes = codes
        self.options = options
        self.placement = placement?.count == 162 ? placement : nil
        for id in ids { idsOf[markerKind(id)].append(id) }
        for s in 0..<54 {
            let k = SLOTS[s].kind
            // センターの向きはピースから決まらないので、4 つとも比べる
            looks.append(idsOf[k].flatMap { id in k == 2 ? (0..<4).map { (id, $0) } : [(id, PatternReader.pieceTurn(id, s))] })
        }
        mates = (0..<54).map(matesOf)
    }

    /// センターだけ枠あり（centers: false）か、全部枠なし（true）
    public convenience init(centers: Bool, codes: [Int] = BARE54_CODES, options: PatternOptions, placement: [Double]? = nil) {
        self.init(ids: (0..<54).filter { centers || markerKind($0) != 2 }, codes: codes, options: options, placement: placement)
    }

    /// マス s に ID のシールがあるときの印刷の向き（マスの四隅の番号で何回ずれるか）。センターは決まらないので 0
    static func pieceTurn(_ id: Int, _ s: Int) -> Int {
        let a = SLOTS[id], b = SLOTS[s]
        for Q in LATTICE_ORIENTATIONS {
            let q = Q.map(Double.init)
            if mulRV(q, a.n) != b.n || mulRV(q, a.pos.map(Double.init)) != b.pos.map(Double.init) { continue }
            let c = mulRV(q, a.corners[0][0])
            for r in 0..<4 where zip(b.corners[r][0], c).allSatisfy({ abs($0 - $1) < 1e-6 }) { return r }
        }
        return 0
    }

    private func matesOf(_ s: Int) -> [(s: Int, ci: [Int])] {
        if SLOTS[s].kind == 2 { return [] }
        return (0..<54).filter { $0 != s && SLOTS[$0].pos == SLOTS[s].pos }.map { m in
            (m, looks[s].map { c in
                // ID c を s に運ぶ回し方で、m に来るのはどのシールか
                let q = LATTICE_ORIENTATIONS.first { q in
                    let q = q.map(Double.init)
                    return mulRV(q, SLOTS[c.id].n) == SLOTS[s].n && mulRV(q, SLOTS[c.id].pos.map(Double.init)) == SLOTS[s].pos.map(Double.init)
                }!.map(Double.init)
                let id = (0..<54).first { SLOTS[$0].pos == SLOTS[c.id].pos && mulRV(q, SLOTS[$0].n) == SLOTS[m].n }!
                return looks[m].firstIndex { $0.id == id } ?? -1
            })
        }
    }

    /// 印刷の点 → マスの点（どちらも真ん中が 0・マスの間隔 = 1。貼った位置と、マスの中の向きを入れる）
    @inline(__always) private func pattern(_ id: Int, _ rot: Int, atSlot x: Double, _ y: Double) -> (Double, Double) {
        // マスの向き → 印刷の向き
        var u: Double, v: Double
        switch rot {
        case 0: (u, v) = (x, y)
        case 1: (u, v) = (y, -x)
        case 2: (u, v) = (-x, -y)
        default: (u, v) = (-y, x)
        }
        if let p = placement {
            let du = u - p[id * 3], dv = v - p[id * 3 + 1], a = p[id * 3 + 2]
            let cs = cos(a), sn = sin(a)
            (u, v) = (cs * du + sn * dv, cs * dv - sn * du)
        }
        return (u, v)
    }

    /// 見本の表（ID・マスの中の向きごとに、初めて使うときに作る）
    private final class Print {
        /// 点の数でずらした（±SHIFT）25 マスの見本。明るさと傾きを除いてある。((dy + SHIFT) * (2 * SHIFT + 1) + dx + SHIFT) * 4 個
        var coarse: [SIMD8<Float>] = []
        /// 細かい見本（1 マスを FINE 等分・まわりに EDGE 点）。レンズのぼけの分だけぼかしてある。明るさ・横の傾き・縦の傾きの順に F × F ずつ
        var fine: [Float] = []
        /// 動いていないときの、位置合わせの見本（settle）
        var still: Slope?
    }
    /// 位置合わせの見本: 1・横・縦・見本・見本の横の傾き・縦の傾き（行の幅 ROW。n × n の外は 0）と、解くための表（3〜5 行目）
    private struct Slope {
        var t: [SIMD8<Float>]
        var inv: [Double]
    }
    static let ROW = 24 // 5 * FINE を 8 の倍数に切り上げた幅
    static let SHIFT = 6
    static let FINE = 4
    static let EDGE = 16
    static let F = 5 * FINE + 2 * EDGE
    private var prints = [Print?](repeating: nil, count: 54 * 4)

    private func print(_ id: Int, _ rot: Int) -> Print {
        if let p = prints[id * 4 + rot] { return p }
        let p = Print()
        let SUB = PatternReader.SUB, K = PatternReader.SHIFT, F = PatternReader.F, code = codes[id], cell = options.cell
        let dark = { (x: Double, y: Double) -> Float in
            let (u, v) = self.pattern(id, rot, atSlot: x, y)
            let c = Int((u / cell + 1.5).rounded(.down)), r = Int((v / cell + 1.5).rounded(.down))
            return c >= 0 && c < 3 && r >= 0 && r < 3 && (code >> (r * 3 + c)) & 1 == 0 ? 1 : 0
        }
        // 点の数でずらした見本は、広めに 1 回だけ描き、1 マス（SUB × SUB 点）ずつ足しておいたものから拾う
        let step = cell / Double(SUB), half = 2.5 * Double(SUB) - 0.5 + Double(K), wide = 5 * SUB + 2 * K
        var sums = [Float](repeating: 0, count: wide * wide)
        for j in 0..<wide { for i in 0..<wide where dark((Double(i) - half) * step, (Double(j) - half) * step) > 0 {
            for y in max(0, j - SUB + 1)...j { for x in max(0, i - SUB + 1)...i { sums[y * wide + x] += 1 } }
        } }
        p.coarse.reserveCapacity((2 * K + 1) * (2 * K + 1) * 4)
        for dy in -K...K { for dx in -K...K {
            var t = [Float](repeating: 0, count: 32)
            var m: Float = 0, gx: Float = 0, gy: Float = 0
            for j in 0..<5 { for i in 0..<5 {
                let q = sums[(j * SUB - dy + K) * wide + i * SUB - dx + K]
                t[j * 5 + i] = q
                m += q / 25
                gx += q * Float(i - 2) / 50
                gy += q * Float(j - 2) / 50
            } }
            for j in 0..<5 { for i in 0..<5 { t[j * 5 + i] -= m + gx * Float(i - 2) + gy * Float(j - 2) } }
            for k in 0..<4 { p.coarse.append(SIMD8(t[(k * 8)..<(k * 8 + 8)])) }
        } }
        let fs = cell / Double(PatternReader.FINE), fh = Double(F) / 2 - 0.5
        var raw = [Float](repeating: 0, count: F * F)
        for j in 0..<F { for i in 0..<F { raw[j * F + i] = dark((Double(i) - fh) * fs, (Double(j) - fh) * fs) } }
        var soft = raw
        for j in 1..<(F - 1) { for i in 1..<(F - 1) {
            var v: Float = 0
            for (dj, a) in [(-1, Float(0.25)), (0, 0.5), (1, 0.25)] { for (di, b) in [(-1, Float(0.25)), (0, 0.5), (1, 0.25)] { v += a * b * raw[(j + dj) * F + i + di] } }
            soft[j * F + i] = v
        } }
        p.fine = soft + [Float](repeating: 0, count: 2 * F * F)
        for j in 1..<(F - 1) { for i in 1..<(F - 1) {
            p.fine[F * F + j * F + i] = (soft[j * F + i + 1] - soft[j * F + i - 1]) / 2
            p.fine[2 * F * F + j * F + i] = (soft[(j + 1) * F + i] - soft[(j - 1) * F + i]) / 2
        } }
        prints[id * 4 + rot] = p
        return p
    }

    /// 動き (mu, mv)（点の数）の間のずれ（通った所を順に）
    private static func path(_ mu: Double, _ mv: Double) -> [(Double, Double)] {
        let long = max(abs(mu), abs(mv))
        if long < 0.75 { return [(0, 0)] }
        let k = min(9, Int((long / 0.75).rounded(.up)) + 1)
        return (0..<k).map { let a = Double($0) / Double(k - 1) - 0.5; return (a * mu, a * mv) }
    }

    // マス s の平面（写したマーカーの四隅から）: 点 (x, y)（マスの間隔 = 1）→ 画像
    struct Plane {
        var o = SIMD3<Double>(0, 0, 0), a = SIMD3<Double>(0, 0, 0), b = SIMD3<Double>(0, 0, 0)
        var f = 0.0, cx = 0.0, cy = 0.0
        @inline(__always) func at(_ x: Double, _ y: Double) -> (Double, Double) {
            let p = o + x * a + y * b
            return (cx + f * p.x / p.z, cy + f * p.y / p.z)
        }
    }

    static func plane(_ s: Int, _ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?) -> Plane {
        let sl = SLOTS[s], b = sl.corners[0], k = 1 / MARKER_SIDE
        var o = sl.c, x = (0..<3).map { (b[1][$0] - b[0][$0]) * k }, y = (0..<3).map { (b[3][$0] - b[0][$0]) * k }
        if let t = turn, sl.pos[t.axis] == t.layer {
            let R = PatternReader.axisRot(t.axis, t.angle)
            o = mulRV(R, o)
            x = mulRV(R, x)
            y = mulRV(R, y)
        }
        let po = mulRV(pose.R, o), px = mulRV(pose.R, x), py = mulRV(pose.R, y)
        return Plane(o: SIMD3(po[0] + pose.t[0], po[1] + pose.t[1], po[2] + pose.t[2]), a: SIMD3(px[0], px[1], px[2]), b: SIMD3(py[0], py[1], py[2]), f: cam.f, cx: cam.cx, cy: cam.cy)
    }

    static func axisRot(_ axis: Int, _ a: Double) -> [Double] {
        let c = cos(a), s = sin(a)
        return axis == 0 ? [1, 0, 0, 0, c, -s, 0, s, c] : axis == 1 ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1]
    }

    /// 0 以上の小数の切り捨て（大きな数を足して整数のビットにする）
    @inline(__always) private static func floor(_ x: SIMD8<Float>) -> (whole: SIMD8<Float>, bits: SIMD8<UInt32>) {
        let big: Float = 8_388_608
        var n = (x + big) - big
        n.replace(with: n - 1, where: n .> x)
        return (n, unsafeBitCast(n + big, to: SIMD8<UInt32>.self) & 0x7F_FFFF)
    }

    /// 平面 pl の格子の点（x = x0 + i·step・y = y0 + j·step。nx × ny、nx は 8 の倍数に切り上げて書く）の明るさ max(R, G) を out（行の幅 row）に。
    /// 点ごとに写して、Y はまわりの 4 画素から、色は点のある 2×2 画素から求める（8 点ずつ）。青は入れない: 青い面は暗い青に白い模様なので、入れると本体も白も同じ明るさになる
    private func sample(_ img: YUVImage, _ pl: Plane, _ x0: Double, _ y0: Double, _ step: Double, _ nx: Int, _ ny: Int, rotated: Bool, _ out: UnsafeMutablePointer<Float>, _ row: Int) {
        typealias V = SIMD8<Float>
        let luma = UnsafeRawPointer(img.y), chroma = UnsafeRawPointer(img.uv)
        let lane = V(0, 1, 2, 3, 4, 5, 6, 7)
        let da = pl.a * step, f = Float(pl.f)
        let dx = Float(da.x), dy = Float(da.y), dz = Float(da.z)
        let ou = Float(rotated ? pl.cy : pl.cx), ov = Float(rotated ? Double(img.height - 1) - pl.cx : pl.cy)
        let zero = V(), endU = V(repeating: Float(img.width) - 1.001), endV = V(repeating: Float(img.height) - 1.001)
        for j in 0..<ny {
            let p = pl.o + x0 * pl.a + (y0 + Double(j) * step) * pl.b
            let px = Float(p.x), py = Float(p.y), pz = Float(p.z)
            for i in stride(from: 0, to: nx, by: 8) {
                let k = lane + Float(i)
                let z = f / (pz + k * dz)
                let X = (px + k * dx) * z, Y = (py + k * dy) * z
                var u = ou + (rotated ? Y : X), v = ov + (rotated ? -X : Y)
                u.replace(with: zero, where: u .< zero)
                u.replace(with: endU, where: u .> endU)
                v.replace(with: zero, where: v .< zero)
                v.replace(with: endV, where: v .> endV)
                let (un, iu) = PatternReader.floor(u), (vn, iv) = PatternReader.floor(v)
                let at = iv &* UInt32(truncatingIfNeeded: img.yRow) &+ iu
                // 色の画素の真ん中は、Y の画素 2 つの間
                let cu = PatternReader.floor((u + 0.5) * 0.5).bits, cv = PatternReader.floor((v + 0.5) * 0.5).bits
                let cat = cv &* UInt32(truncatingIfNeeded: img.uvRow) &+ cu &* 2
                var q = SIMD8<UInt32>(), c = SIMD8<UInt32>()
                for l in 0..<8 {
                    let a = Int(at[l])
                    q[l] = UInt32(luma.loadUnaligned(fromByteOffset: a, as: UInt16.self)) | UInt32(luma.loadUnaligned(fromByteOffset: a + img.yRow, as: UInt16.self)) << 16
                    c[l] = UInt32(chroma.loadUnaligned(fromByteOffset: Int(cat[l]), as: UInt16.self))
                }
                @inline(__always) func part(_ x: SIMD8<UInt32>) -> V { unsafeBitCast((x & 255) | 0x4B00_0000, to: V.self) - 8_388_608 }
                let a = u - un, b = v - vn
                let p0 = part(q), p1 = part(q &>> 8), q0 = part(q &>> 16), q1 = part(q &>> 24)
                let t0 = p0 + (p1 - p0) * a, t1 = q0 + (q1 - q0) * a
                let cb = part(c) - 128, cr = part(c &>> 8) - 128
                let R = cr * 1.5748, G = cb * -0.1873 - cr * 0.4681
                var m = t0 + (t1 - t0) * b + R.replacing(with: G, where: G .> R)
                m.replace(with: zero, where: m .< zero)
                m.replace(with: V(repeating: 255), where: m .> V(repeating: 255))
                UnsafeMutableRawPointer(out + j * row + i).storeBytes(of: m, as: V.self)
            }
        }
    }

    /// 予測した姿勢 (pose, turn) のマスのうち、taken（読めた枠ありのマーカー）が占めていない所の模様を読む。
    /// last: 1 つ前のコマの姿勢と層（ぶれの向きと長さに使う）。only: 見るマス（ビット）。known: マスごとの、少し前にそこで読めた ID（−1 = ない）。rotated: 当てはめの (x, y) = 画像の (高さ − 1 − y', x')（ネイティブ版は横のバッファを縦に直して当てはめる）
    public func read(_ img: YUVImage, _ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?, last: (pose: LatticePose, turn: LatticeTurn?)?,
                     taken: [LatticeMarker], rotated: Bool = false, only: UInt64 = .max, known: [Int]? = nil) -> [LatticeMarker] {
        trace.removeAll(keepingCapacity: true)
        looked.removeAll(keepingCapacity: true)
        spots.removeAll(keepingCapacity: true)
        let o = options, SUB = PatternReader.SUB, reach = o.reach
        proj.project(cam, Rigid(pose), turn)
        if let l = last { before.project(cam, Rigid(l.pose), l.turn) }
        // 見るマス
        var slots: [Int] = []
        let W = rotated ? img.height : img.width, H = rotated ? img.width : img.height
        for q in 0..<proj.seenN[3] {
            let s = proj.seen[3 * 54 + q]
            if idsOf[SLOTS[s].kind].isEmpty || only >> UInt64(s) & 1 == 0 { continue }
            _ = proj.corners(s)
            let p = proj.p + s * 10
            let c = (p[0], p[1])
            // つぶれて見えるマスは読めない（マーカーの面積が、いちばん長い辺の 2 乗の 1/5 より小さい）
            var area = 0.0, long = 0.0
            for k in 0..<4 {
                let a = 2 + 2 * k, b = 2 + 2 * ((k + 1) % 4)
                area += p[a] * p[b + 1] - p[b] * p[a + 1]
                long = max(long, hypot(p[b] - p[a], p[b + 1] - p[a + 1]))
            }
            area = abs(area) / 2
            if area < 0.2 * long * long { continue }
            if (area.squareRoot() / MARKER_SIDE) * o.cell < 2.2 { continue }
            let half = long / MARKER_SIDE * 0.75
            if c.0 < half || c.1 < half || c.0 > Double(W) - half || c.1 > Double(H) - half { continue }
            // 斜めの面ではとなりのマスがつぶれた向きに近づくので、短い方の辺で比べる
            if taken.contains(where: { hypot(($0.corners[0] + $0.corners[4]) / 2 - c.0, ($0.corners[1] + $0.corners[5]) / 2 - c.1) < 0.5 * area / long / MARKER_SIDE }) { continue }
            slots.append(s)
        }
        guard !slots.isEmpty else { return [] }
        looked = slots
        let P = 5 * SUB + 2 * reach // 広めに取った点
        let half = Double(P) / 2, step = o.cell / Double(SUB)
        precondition(P <= 40)
        var found: [(m: LatticeMarker, score: Double, slot: Int, at: (Double, Double))] = []
        // 別の ID が似た見え方になることがあるので、マスごとには決めず、色とピースと前のコマで見分ける（resolve）
        var seen: [Seen] = []
        for s in slots {
            let pl = PatternReader.plane(s, cam, pose, turn)
            // 動き（点の数）: 前のコマの真ん中 → 今の真ん中を、マスの平面の向きで
            var mu = 0.0, mv = 0.0
            if last != nil, before.ok[s] != 0 {
                let dx = (proj.p[s * 10] - before.p[s * 10]) * o.shutter, dy = (proj.p[s * 10 + 1] - before.p[s * 10 + 1]) * o.shutter
                let c = pl.at(0, 0), e = pl.at(step, 0), h = pl.at(0, step)
                let a = e.0 - c.0, b = h.0 - c.0, p = e.1 - c.1, q = h.1 - c.1, det = a * q - b * p
                if abs(det) > 1e-9 {
                    mu = (dx * q - b * dy) / det
                    mv = (a * dy - dx * p) / det
                    let l = max(abs(mu), abs(mv))
                    if l > 12 { mu *= 12 / l; mv *= 12 / l }
                }
            }
            let cand = looks[s], paths = PatternReader.path(mu, mv)
            blur(cand, paths)
            pts.withUnsafeMutableBufferPointer { sample(img, pl, (0.5 - half) * step, (0.5 - half) * step, step, P, P, rotated: rotated, $0.baseAddress!, 48) }
            sumCells(P)
            // 少し前に読めた ID があれば、まずそれだけで場所を探す。だめなら全部で
            let ci = known.flatMap { k in k[s] < 0 ? nil : cand.firstIndex { $0.id == k[s] } }
            var top = ci.map { find(cand, $0..<($0 + 1)) } ?? Top()
            if !good(top) { top = find(cand, cand.indices) }
            if top.ci < 0 { continue }
            seen.append(Seen(s: s, plane: pl, paths: paths, fit: Array(most[0..<cand.count]), at: Array(spotOf[0..<cand.count]), may: colorsMay(img, pl, rotated: rotated)))
        }
        for r in resolve(seen, known) {
            let q = seen[r.at]
            let c = looks[q.s][r.ci]
            let o = q.at[r.ci]
            if let (m, at) = marker(c.id, c.rot, q.plane, q.paths, o.dx, o.dy, img, rotated) { found.append((m, r.fit, q.s, at)) }
        }
        // 同じ ID が 2 か所なら、よく合う方
        var out: [LatticeMarker] = []
        for (i, f) in found.enumerated() where !found.enumerated().contains(where: { j, e in e.m.id == f.m.id && (e.score > f.score || (e.score == f.score && j < i)) }) {
            out.append(f.m)
            spots.append(PatternSpot(s: f.slot, id: f.m.id, u: f.at.0, v: f.at.1, again: known?[f.slot] == f.m.id))
        }
        return out
    }

    /// 見本との合い方がいちばん良かった所
    private struct Top {
        var fit: Float = 0, second: Float = 0 // second: ほかの ID の一番
        var ci = -1, dx = 0, dy = 0
        var contrast: Float = 0
    }

    private func good(_ t: Top) -> Bool {
        t.ci >= 0 && Double(t.fit) >= options.fit && Double(PatternReader.worth(t.fit) - PatternReader.worth(t.second)) >= options.margin && Double(t.contrast) >= options.contrast
    }

    /// 合い方 → もっともらしさ（対数）: 見本で説明できない残り 1 − 合い方 が少ないほど高い
    private static func worth(_ fit: Float) -> Float { -log(1 - min(fit, 0.97)) }

    /// 比べる見本を、動きの分だけぼかして T・norm に
    private func blur(_ cand: [(id: Int, rot: Int)], _ paths: [(Double, Double)]) {
        let K = PatternReader.SHIFT, k = 1 / Float(paths.count)
        for (ci, c) in cand.enumerated() {
            var t = (SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>())
            print(c.id, c.rot).coarse.withUnsafeBufferPointer { p in
                for (dx, dy) in paths {
                    let at = ((Int(dy.rounded()) + K) * (2 * K + 1) + Int(dx.rounded()) + K) * 4
                    t.0 += p[at]
                    t.1 += p[at + 1]
                    t.2 += p[at + 2]
                    t.3 += p[at + 3]
                }
            }
            t = (t.0 * k, t.1 * k, t.2 * k, t.3 * k)
            T[ci * 4] = t.0
            T[ci * 4 + 1] = t.1
            T[ci * 4 + 2] = t.2
            T[ci * 4 + 3] = t.3
            var n = t.0 * t.0
            n += t.1 * t.1
            n += t.2 * t.2
            n += t.3 * t.3
            norm[ci] = n.sum()
        }
    }

    /// 写した P × P 点を、模様の 1 マスの大きさ（3 × 3 点）ずつ足す
    private func sumCells(_ P: Int) {
        pts.withUnsafeBufferPointer { a in box.withUnsafeMutableBufferPointer { b in
            let p = UnsafeRawPointer(a.baseAddress!), o = UnsafeMutableRawPointer(b.baseAddress!), row = 48 * 4
            for j in 0..<(P - 2) {
                var i = 0
                while i < P - 2 {
                    var v = SIMD8<Float>()
                    for r in 0..<3 {
                        let q = p + (j + r) * row + i * 4
                        var w = q.loadUnaligned(as: SIMD8<Float>.self)
                        w += (q + 4).loadUnaligned(as: SIMD8<Float>.self)
                        w += (q + 8).loadUnaligned(as: SIMD8<Float>.self)
                        v += w
                    }
                    (o + j * row + i * 4).storeBytes(of: v, as: SIMD8<Float>.self)
                    i += 8
                }
            }
        } }
    }

    // 25 マスの横・縦の番号（真ん中が 0）を、cells の並びに分けたもの
    private static let acrossA = SIMD8<Float>(-2, -1, 0, 1, 2, -2, -1, 0), acrossC = SIMD8<Float>(1, 2, -2, -1, 0, 1, 2, -2), acrossD = SIMD8<Float>(-1, 0, 1, 2, -2, -1, 0, 1)
    private static let downA = SIMD8<Float>(-2, -2, -2, -2, -2, -1, -1, -1), downC = SIMD8<Float>(-1, -1, 0, 0, 0, 0, 0, 1), downD = SIMD8<Float>(1, 1, 1, 1, 2, 2, 2, 2)

    private typealias Cells = (SIMD8<Float>, SIMD8<Float>, SIMD8<Float>, SIMD8<Float>, n: Float)

    @inline(__always) private static func dot(_ t: UnsafePointer<SIMD8<Float>>, _ S: Cells) -> Float {
        var v = t[0] * S.0
        v += t[1] * S.1
        v += t[2] * S.2
        v += t[3] * S.3
        return v.sum()
    }

    // 25 マスのうち、模様のまわりの 16 マス
    private static let rimA = SIMD8<Float>(1, 1, 1, 1, 1, 1, 0, 0) .> 0, rimC = SIMD8<Float>(0, 1, 1, 0, 0, 0, 1, 1) .> 0, rimD = SIMD8<Float>(0, 0, 0, 1, 1, 1, 1, 1) .> 0

    /// ずれ (ox, oy) のときの 25 マスの明るさ（横の並びは見本と同じ）と、一様な明るさと傾きの分を除いた大きさ + ざらつき（点の明るさ 1 の分）。
    /// 模様のまわりにはシールの外の本体も写り、刷った色が本体の色と違うと、そこだけ明るさが変わって見本と合わない。まわりの明るさは、模様の中でいちばん明るいマスまでにする（white: いちばん暗いマスから）
    @inline(__always) private static func cells(_ b: UnsafePointer<Float>, _ ox: Int, _ oy: Int, white: Bool) -> Cells {
        let q = b + oy * 48 + ox, R = 3 * 48
        let q1 = q + R, q2 = q1 + R, q3 = q2 + R, q4 = q3 + R
        var a = SIMD8<Float>(q[0], q[3], q[6], q[9], q[12], q1[0], q1[3], q1[6])
        var c = SIMD8<Float>(q1[9], q1[12], q2[0], q2[3], q2[6], q2[9], q2[12], q3[0])
        var d = SIMD8<Float>(q3[3], q3[6], q3[9], q3[12], q4[0], q4[3], q4[6], q4[9])
        var l: Float = q4[12]
        let inner = SIMD8<Float>(a[6], a[7], c[0], c[3], c[4], c[5], d[0], d[1])
        let ground: Float = white ? min(inner.min(), d[2]) : max(inner.max(), d[2]), g = SIMD8<Float>(repeating: ground)
        a.replace(with: g, where: (white ? a .< g : a .> g) .& rimA)
        c.replace(with: g, where: (white ? c .< g : c .> g) .& rimC)
        d.replace(with: g, where: (white ? d .< g : d .> g) .& rimD)
        l = white ? max(l, ground) : min(l, ground)
        let all: SIMD8<Float> = a + c + d
        let m: Float = all.sum() + l
        var x: SIMD8<Float> = a * PatternReader.acrossA
        x += c * PatternReader.acrossC
        x += d * PatternReader.acrossD
        let gx: Float = x.sum() + 2 * l
        var y: SIMD8<Float> = a * PatternReader.downA
        y += c * PatternReader.downC
        y += d * PatternReader.downD
        let gy: Float = y.sum() + 2 * l
        var z: SIMD8<Float> = a * a
        z += c * c
        z += d * d
        var n: Float = z.sum() + l * l + 25 * 81
        n -= m * m / 25
        n -= gx * gx / 50
        n -= gy * gy / 50
        return (a, c, d, SIMD8(l, 0, 0, 0, 0, 0, 0, 0), n)
    }

    /// 答え which だけを 1 点おきの場所で探し、合いそうなら、そのまわりで全部の答えと比べる
    private func find(_ cand: [(id: Int, rot: Int)], _ which: Range<Int>) -> Top {
        let reach = options.reach, t = scan(cand, which, (reach, reach), reach - 1, by: 2)
        return t.fit < PatternReader.rough ? Top() : scan(cand, cand.indices, (t.dx + reach, t.dy + reach), 1, by: 1)
    }

    /// 答え which を、ずれ at のまわり ±r（by おき）で比べる。答えごとの一番は most・spotOf に
    private func scan(_ cand: [(id: Int, rot: Int)], _ which: Range<Int>, _ at: (Int, Int), _ r: Int, by: Int) -> Top {
        let reach = options.reach, far = Float(options.far)
        var top = Top()
        // 符号: 暗い模様は負・青の白い模様は正
        for ci in which {
            most[ci] = 0
            sign[ci] = options.whiteOnBlue && cand[ci].id >= 45 ? 1 : -1
        }
        let both = options.whiteOnBlue && which.contains { cand[$0].id >= 45 }
        box.withUnsafeBufferPointer { b in T.withUnsafeBufferPointer { tb in norm.withUnsafeBufferPointer { nb in most.withUnsafeMutableBufferPointer { mo in sign.withUnsafeBufferPointer { sg in
            for oy in stride(from: at.1 - r, through: at.1 + r, by: by) where oy >= 0 && oy <= 2 * reach { for ox in stride(from: at.0 - r, through: at.0 + r, by: by) where ox >= 0 && ox <= 2 * reach {
                let S = PatternReader.cells(b.baseAddress!, ox, oy, white: false), W = both ? PatternReader.cells(b.baseAddress!, ox, oy, white: true) : S
                let away = (ox - reach) * (ox - reach) + (oy - reach) * (oy - reach)
                let less: Float = far * Float(away)
                for ci in which {
                    let d: Float = sg[ci] > 0 ? PatternReader.dot(tb.baseAddress! + ci * 4, W) : -PatternReader.dot(tb.baseAddress! + ci * 4, S)
                    if d <= 0 { continue }
                    let r: Float = d * d / ((sg[ci] > 0 ? W.n : S.n) * nb[ci]) - less
                    if r <= mo[ci] { continue }
                    mo[ci] = r
                    spotOf[ci] = (ox - reach, oy - reach, d / nb[ci])
                    if r > top.fit { top = Top(fit: r, second: 0, ci: ci, dx: ox - reach, dy: oy - reach, contrast: d / nb[ci]) }
                }
            } }
        } } } } }
        for ci in which where ci != top.ci { top.second = max(top.second, most[ci]) }
        return top
    }

    /// 見本と比べたマス 1 つ
    private struct Seen {
        var s: Int
        var plane: Plane
        var paths: [(Double, Double)]
        var fit: [Float] // looks[s] ごとの合い方
        var at: [(dx: Int, dy: Int, contrast: Float)]
        var may: [Bool] // 面の色ごとに、このマスの色でありうるか
    }

    /// 面の色ごとに、マスの本体の色として明らかに違わないか（赤と橙・橙と黄のように近い色どうしは外さない）
    private func colorsMay(_ img: YUVImage, _ pl: Plane, rotated: Bool) -> [Bool] {
        let k = 6.8 / 19.05, bh = Double(img.height - 1)
        var c: [[Int]] = [[], [], []]
        for (x, y) in [(-k, -k), (0, -k), (k, -k), (k, 0), (k, k), (0, k), (-k, k), (-k, 0)] {
            let p = pl.at(x, y), (u, v) = rotated ? (p.1, bh - p.0) : p
            let q = img.rgb(min(max(Int(u.rounded()), 0), img.width - 1), min(max(Int(v.rounded()), 0), img.height - 1))
            c[0].append(q.r); c[1].append(q.g); c[2].append(q.b)
        }
        let m = c.map { let a = $0.sorted(); return Double(a[3] + a[4]) / 2 }, hi = m.max()!, d = hi - m.min()!
        if hi < 40 { return [Bool](repeating: true, count: 6) }
        let sat = d / hi
        var hue = 0.0
        if d > 0 { hue = 60 * (hi == m[0] ? (m[1] - m[2]) / d : hi == m[1] ? 2 + (m[2] - m[0]) / d : 4 + (m[0] - m[1]) / d) }
        if hue > 300 { hue -= 360 }
        // 面 U R F D L B の本体として写りうる色相と、色みの下限（電球の下の机と、昼の部屋の動画で見た範囲より広め）。
        // 白は色みが少ない。青は模様の白黒が逆なので、ここでは外さない
        let can = { (a: Double, b: Double, s: Double) in hue > a && hue < b && sat > s }
        return [sat < 0.5, can(-30, 25, 0.25), can(40, 170, 0.2), can(35, 80, 0.3), can(5, 45, 0.35), true]
    }

    /// どの ID かを決める: もっともらしさを、同じピースの写っているマスで足し合わせて、2 番目との差を見る。
    /// 少し前にそこで読めた ID には 1 を足し、本体の色の合わない ID からは 1.5 を引く（外しはしない。明かりで色を見誤っても、よく合えば読める）
    private func resolve(_ seen: [Seen], _ known: [Int]?) -> [(at: Int, ci: Int, fit: Double)] {
        var at = [Int](repeating: -1, count: 54)
        for (i, q) in seen.enumerated() { at[q.s] = i }
        let own = seen.map { q in looks[q.s].indices.map { ci -> Float in
            let id = looks[q.s][ci].id
            return PatternReader.worth(q.fit[ci]) + (known?[q.s] == id ? 1 : 0) - (q.may[id / 9] ? 0 : 1.5)
        } }
        var out: [(at: Int, ci: Int, fit: Double)] = []
        for (n, q) in seen.enumerated() {
            var ci = -1
            var best: Float = 0, second: Float = 0
            for i in own[n].indices {
                var v = own[n][i]
                for m in mates[q.s] where at[m.s] >= 0 && m.ci[i] >= 0 { v += max(0, own[at[m.s]][m.ci[i]]) }
                if v > best { (second, best, ci) = (best, v, i) } else if v > second { second = v }
            }
            if ci < 0 { continue }
            let fit = Double(q.fit[ci]), contrast = Double(q.at[ci].contrast), gap = Double(best - second)
            trace.append((q.s, looks[q.s][ci].id, fit, gap, contrast, hypot(Double(q.at[ci].dx), Double(q.at[ci].dy))))
            if fit < options.fit || gap < options.margin || contrast < options.contrast { continue }
            out.append((n, ci, fit))
        }
        return out
    }

    /// 読めた模様 → マーカー（場所を細かく決めてから、今のシールの四隅で）
    private func marker(_ id: Int, _ rot: Int, _ pl: Plane, _ paths: [(Double, Double)], _ ox: Int, _ oy: Int, _ img: YUVImage, _ rotated: Bool) -> (LatticeMarker, at: (Double, Double))? {
        let step = options.cell / Double(PatternReader.SUB)
        guard let (dx, dy) = settle(print(id, rot), paths, Double(ox) * step, Double(oy) * step, img, pl, rotated) else { return nil }
        // 印刷した左上から（向き rot のときの今のシールの四隅）
        let h = MARKER_SIDE / 2
        let base = [(-h, -h), (h, -h), (h, h), (-h, h)]
        var c: [Double] = []
        c.reserveCapacity(8)
        for k in 0..<4 {
            let q = base[(k + rot) % 4]
            let (u, v) = pl.at(q.0 + dx, q.1 + dy)
            c.append(u)
            c.append(v)
        }
        var side = 0.0
        for k in 0..<4 { side += hypot(c[(2 * k + 2) % 8] - c[2 * k], c[(2 * k + 3) % 8] - c[2 * k + 1]) / 4 }
        return (LatticeMarker(id: id, corners: c, side: side), pl.at(dx, dy))
    }

    /// 位置合わせの見本（ぶれの分だけ重ねる）
    private static func slope(_ p: Print, _ paths: [(Double, Double)]) -> Slope? {
        let sub = FINE, n = 5 * sub, E = EDGE, F = PatternReader.F, k = Double(sub) / Double(SUB), V = ROW / 8
        var t = [SIMD8<Float>](repeating: SIMD8(), count: 6 * n * V)
        let w = 1 / Float(paths.count)
        p.fine.withUnsafeBufferPointer { f in
            let raw = UnsafeRawPointer(f.baseAddress!)
            for (dx, dy) in paths {
                let ox = min(2 * E - 4, max(0, E - Int((dx * k).rounded()))), oy = min(2 * E, max(0, E - Int((dy * k).rounded())))
                for c in 0..<3 { for j in 0..<n { for i in 0..<V {
                    t[((3 + c) * n + j) * V + i] += raw.loadUnaligned(fromByteOffset: ((c * F + j + oy) * F + ox + 8 * i) * 4, as: SIMD8<Float>.self) * w
                } } }
            }
        }
        for j in 0..<n { for i in 0..<V {
            t[j * V + i] = SIMD8(repeating: 1)
            let across = SIMD8<Float>(0, 1, 2, 3, 4, 5, 6, 7) + Float(8 * i)
            t[(n + j) * V + i] = across / Float(n) - 0.5
            t[(2 * n + j) * V + i] = SIMD8(repeating: Float(j) / Float(n) - 0.5)
            // n より右は使わない
            for l in 0..<8 where 8 * i + l >= n { for c in 0..<6 { t[(c * n + j) * V + i][l] = 0 } }
        } }
        var M = [[Double]](repeating: [Double](repeating: 0, count: 6), count: 6)
        for a in 0..<6 { for b in a..<6 {
            var s = SIMD8<Float>()
            for i in 0..<(n * V) { s += t[a * n * V + i] * t[b * n * V + i] }
            M[a][b] = Double(s.sum())
            M[b][a] = M[a][b]
        } }
        // 逆の表の 3〜5 行目（対称なので、単位の列を解いたもの）
        var inv: [Double] = []
        for r in 3..<6 {
            guard let x = solveLin(M, (0..<6).map { $0 == r ? 1 : 0 }) else { return nil }
            inv += x
        }
        return Slope(t: t, inv: inv)
    }

    /// 模様の場所を細かく決める: 写り = 明るさ + 傾き + 暗さ × 見本 をずれについて直線で近似して解く（3 回まで）
    private func settle(_ p: Print, _ paths: [(Double, Double)], _ dx0: Double, _ dy0: Double, _ img: YUVImage, _ pl: Plane, _ rotated: Bool) -> (Double, Double)? {
        let sub = PatternReader.FINE, n = 5 * sub, N = n * PatternReader.ROW / 8
        let step = options.cell / Double(sub), half = Double(n) / 2 - 0.5
        let still = paths.count == 1
        if still && p.still == nil { p.still = PatternReader.slope(p, paths) }
        guard let sl = still ? p.still : PatternReader.slope(p, paths) else { return nil }
        var dx = dx0, dy = dy0
        for _ in 0..<3 {
            var b = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
            pts.withUnsafeMutableBufferPointer { q in
                sample(img, pl, dx - half * step, dy - half * step, step, n, n, rotated: rotated, q.baseAddress!, PatternReader.ROW)
                let raw = UnsafeRawPointer(q.baseAddress!)
                sl.t.withUnsafeBufferPointer { t in
                    var s = (SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>())
                    for i in 0..<N {
                        let v = raw.loadUnaligned(fromByteOffset: i * 32, as: SIMD8<Float>.self)
                        s.0 += t[i] * v
                        s.1 += t[N + i] * v
                        s.2 += t[2 * N + i] * v
                        s.3 += t[3 * N + i] * v
                        s.4 += t[4 * N + i] * v
                        s.5 += t[5 * N + i] * v
                    }
                    b = (Double(s.0.sum()), Double(s.1.sum()), Double(s.2.sum()), Double(s.3.sum()), Double(s.4.sum()), Double(s.5.sum()))
                }
            }
            let r = (0..<3).map { k -> Double in
                let v = 6 * k
                return sl.inv[v] * b.0 + sl.inv[v + 1] * b.1 + sl.inv[v + 2] * b.2 + sl.inv[v + 3] * b.3 + sl.inv[v + 4] * b.4 + sl.inv[v + 5] * b.5
            }
            guard abs(r[0]) > 1 else { return nil }
            // t(x − d) ≈ t − d·t'
            let u = -r[1] / r[0], v = -r[2] / r[0]
            let l = max(abs(u), abs(v)), c = l > 1.5 ? 1.5 / l : 1
            dx += u * c * step
            dy += v * c * step
            if l < 0.05 { break }
        }
        return hypot(dx - dx0, dy - dy0) > options.cell ? nil : (dx, dy)
    }
}
