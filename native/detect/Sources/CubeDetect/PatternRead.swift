// 枠なしのシール（3×3 の模様だけ）を読む。枠がないと画像の中から探せないので、当てはめの続き（前のコマまでの姿勢と、回っている層）から
// 「このコマではここに写るはず」のマスを決め、そこだけを見る。
// - ピースはマスに決まった向きでしか入らないので、比べる見本は 1 マスに 24 通り（角どうし・辺どうし）だけ
// - ぶれは、前のコマからの動きの分だけ見本もぼかして比べる
// - 読めた場所は模様そのものの位置から決める（予測のまま返さない。層の回し始めを見つけるのは、このずれ）
import Dispatch
import Foundation

public struct PatternOptions {
    /// 模様の 1 マスの大きさ（マスの間隔 = 1）
    public var cell = 6.7 / 3 / 19.05
    /// 予測した場所からどこまで探すか（模様の 1 マスの 1/3 が 1）
    public var reach = 5
    /// 見本と写りの合い方（相関の 2 乗）の下限と、2 番目の ID との差の下限
    public var fit = 0.8
    public var margin = 0.12
    /// 予測から離れた答えの減点（点の数の 2 乗に掛ける）
    public var far = 0.003
    /// 明るい所と暗い所の差の下限
    public var contrast = 18.0
    /// 露光がコマの間隔に占める割合（ぶれの長さ）
    public var shutter = 0.7
    /// 青い面は、模様の暗いマスを白で刷ってある
    public var whiteOnBlue = true
    public init() {}
}

public final class PatternReader {
    public var options: PatternOptions
    /// 枠のない ID
    public let ids: [Int]
    private let codes: [Int]
    /// シールの貼った位置（LiveDetector.placement と同じ形）
    private let placement: [Double]?
    // マスの種類ごとの ID・マスごとの見本（SUB 倍に細かい 5×5 マスの暗さ）
    private var idsOf: [[Int]] = [[], [], []]
    private var looks: [[(id: Int, rot: Int)]] = [] // マスごとの、比べる ID と、そのマスにあるときの印刷の向き（0〜3）
    static let SUB = 3
    private var gray: [UInt8] = []
    // 1 マスの作業場（作り直さない）
    private var sums: [Float] = []
    private var T: [SIMD8<Float>] = []
    private var norm: [Float] = []
    private var bestOf: [Float] = []
    private var bestAt: [(dx: Int, dy: Int, contrast: Float)] = []
    /// 貼った角度がばらばらのとき（placement）: マス s に looks[s][ci] があるとき、同じピースのほかのマスに来る ID の、そのマスの looks での番号
    private var mates: [[(s: Int, ci: [Int])]] = []
    /// 前のコマまでに、どこに（当てはめの座標）どの ID があったか（placement があるとき。age: 続けて読めていないコマの数）と、最後の read で引き継いだもの
    private var was: [(x: Double, y: Double, id: Int, age: Int)] = []
    private var kept: [(x: Double, y: Double, id: Int, age: Int)] = []
    private static let KEEP = 24
    private var region = Region(x: 0, y: 0, w: 0, h: 0)
    private let proj = SlotProj()
    private let before = SlotProj()
    /// 調べる用: 最後の read で比べたマス（マス・一番の ID・合い方・2 番との差・明暗の差）
    public var trace: [(slot: Int, id: Int, fit: Double, margin: Double, contrast: Double, shift: Double)] = []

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
        if self.placement != nil { mates = (0..<54).map(matesOf) }
    }

    /// センターだけ枠あり（centers: false）か、全部枠なし（true）
    public convenience init(centers: Bool, options: PatternOptions, placement: [Double]? = nil) {
        self.init(ids: (0..<54).filter { centers || markerKind($0) != 2 }, codes: BARE54_CODES, options: options, placement: placement)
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

    @inline(__always) private func note(_ ci: Int, _ dx: Int, _ dy: Int, _ contrast: Float) { bestAt[ci] = (dx, dy, contrast) }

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
        /// 細かい見本（1 マスを FINE 等分・まわりに EDGE 点）。レンズのぼけの分だけぼかしてある
        var fine: [Float] = []
    }
    static let SHIFT = 6
    static let FINE = 4
    static let EDGE = 8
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
        let step = cell / Double(SUB), half = 2.5 * Double(SUB) - 0.5
        for dy in -K...K { for dx in -K...K {
            var t = [Float](repeating: 0, count: 32)
            for j in 0..<(5 * SUB) { for i in 0..<(5 * SUB) {
                t[(j / SUB) * 5 + i / SUB] += dark((Double(i - dx) - half) * step, (Double(j - dy) - half) * step)
            } }
            var m: Float = 0, gx: Float = 0, gy: Float = 0
            for j in 0..<5 { for i in 0..<5 {
                let q = t[j * 5 + i]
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
        p.fine = raw
        for j in 1..<(F - 1) { for i in 1..<(F - 1) {
            var v: Float = 0
            for (dj, a) in [(-1, Float(0.25)), (0, 0.5), (1, 0.25)] { for (di, b) in [(-1, Float(0.25)), (0, 0.5), (1, 0.25)] { v += a * b * raw[(j + dj) * F + i + di] } }
            p.fine[j * F + i] = v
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

    @inline(__always) private func sample(_ g: UnsafePointer<UInt8>, _ x: Double, _ y: Double) -> Float {
        let u = Float(x - Double(region.x)), v = Float(y - Double(region.y))
        let i = min(max(Int(u), 0), region.w - 2), j = min(max(Int(v), 0), region.h - 2)
        let a = min(max(u - Float(i), 0), 1), b = min(max(v - Float(j), 0), 1)
        let p = g + j * region.w + i, q = p + region.w
        let t = Float(p[0]) * (1 - a) + Float(p[1]) * a
        return t * (1 - b) + (Float(q[0]) * (1 - a) + Float(q[1]) * a) * b
    }

    /// 予測した姿勢 (pose, turn) のマスのうち、taken（読めた枠ありのマーカー）が占めていない所の模様を読む。
    /// last: 1 つ前のコマの姿勢と層（ぶれの向きと長さに使う）。toImage: 当てはめの座標 → 画像の画素（ネイティブ版は横のバッファを縦に直して当てはめる）
    public func read(_ image: PixelImage, _ cam: LatticeCamera, _ pose: LatticePose, _ turn: LatticeTurn?, last: (pose: LatticePose, turn: LatticeTurn?)?,
                     taken: [LatticeMarker], rotated: Bool = false) -> [LatticeMarker] {
        trace.removeAll(keepingCapacity: true)
        var img = image
        img.blue = false // 青い面は暗い青に白い模様。青を入れると、本体も白も同じ明るさになる
        let o = options, SUB = PatternReader.SUB, reach = o.reach
        proj.project(cam, Rigid(pose), turn)
        if let l = last { before.project(cam, Rigid(l.pose), l.turn) }
        // 見るマス
        var slots: [Int] = []
        var x0 = Double.infinity, y0 = Double.infinity, x1 = -Double.infinity, y1 = -Double.infinity
        let bh = Double(img.height - 1) // rotated: 当てはめの (x, y) = 画像の (y, bh − x)
        let W = rotated ? img.height : img.width, H = rotated ? img.width : img.height
        for q in 0..<proj.seenN[3] {
            let s = proj.seen[3 * 54 + q]
            if idsOf[SLOTS[s].kind].isEmpty { continue }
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
            x0 = min(x0, c.0 - half); x1 = max(x1, c.0 + half)
            y0 = min(y0, c.1 - half); y1 = max(y1, c.1 + half)
        }
        guard !slots.isEmpty else { return [] }
        // 明るさの面（当てはめの座標の範囲 → 画像の範囲）
        if rotated {
            let (a, b, c, d) = (y0, bh - x1, y1, bh - x0)
            (x0, y0, x1, y1) = (a, b, c, d)
        }
        let rx = max(0, Int(x0) - 2), ry = max(0, Int(y0) - 2)
        region = Region(x: rx, y: ry, w: min(img.width, Int(x1) + 3) - rx, h: min(img.height, Int(y1) + 3) - ry)
        if region.w < 8 || region.h < 8 { return [] }
        if gray.count < region.w * region.h { gray = [UInt8](repeating: 0, count: region.w * region.h) }
        gray.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: region.w, region: region) }

        let P = 5 * SUB + 2 * reach // 広めに取った点
        let half = Double(P) / 2, step = o.cell / Double(SUB)
        if sums.count != (P + 1) * (P + 1) { sums = [Float](repeating: 0, count: (P + 1) * (P + 1)) }
        var found: [(m: LatticeMarker, score: Double)] = []
        // 貼った角度がばらばらだと、別の ID が同じ見え方になりうる。マスごとには決めず、色とピースで見分ける（resolve）
        let keep = placement != nil
        var seen: [Seen] = []
        gray.withUnsafeBufferPointer { gb in
            let g = gb.baseAddress!
            let far = Float(o.far)
            @inline(__always) func look(_ pl: Plane, _ x: Double, _ y: Double) -> Float {
                let (u, v) = pl.at(x, y)
                return rotated ? sample(g, v, bh - u) : sample(g, u, v)
            }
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
                // 点を写して、左上からの合計にする
                let cand = looks[s], paths = PatternReader.path(mu, mv), K = PatternReader.SHIFT
                T.removeAll(keepingCapacity: true)
                norm.removeAll(keepingCapacity: true)
                for (id, rot) in cand {
                    let p = print(id, rot)
                    var t = (SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>())
                    for (dx, dy) in paths {
                        let at = ((Int(dy.rounded()) + K) * (2 * K + 1) + Int(dx.rounded()) + K) * 4
                        t.0 += p.coarse[at]
                        t.1 += p.coarse[at + 1]
                        t.2 += p.coarse[at + 2]
                        t.3 += p.coarse[at + 3]
                    }
                    let k = 1 / Float(paths.count)
                    t = (t.0 * k, t.1 * k, t.2 * k, t.3 * k)
                    T.append(contentsOf: [t.0, t.1, t.2, t.3])
                    norm.append((t.0 * t.0 + t.1 * t.1 + t.2 * t.2 + t.3 * t.3).sum())
                }
                var top = (fit: Float(0), ci: -1, dx: 0, dy: 0, contrast: Float(0))
                bestOf.removeAll(keepingCapacity: true)
                bestOf.append(contentsOf: repeatElement(0, count: cand.count))
                bestAt.removeAll(keepingCapacity: true)
                for _ in cand { bestAt.append((0, 0, 0)) }
                sums.withUnsafeMutableBufferPointer { sb in
                    let q = sb.baseAddress!
                    for j in 0..<P {
                        var row: Float = 0
                        let o1 = q + (j + 1) * (P + 1) + 1, o0 = q + j * (P + 1) + 1
                        for i in 0..<P {
                            row += look(pl, (Double(i) + 0.5 - half) * step, (Double(j) + 0.5 - half) * step)
                            o1[i] = o0[i] + row
                        }
                    }
                    T.withUnsafeBufferPointer { tb in norm.withUnsafeBufferPointer { nb in bestOf.withUnsafeMutableBufferPointer { bo in
                        for oy in 0...(2 * reach) { for ox in 0...(2 * reach) {
                            var S = (SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>(), SIMD8<Float>())
                            var m: Float = 0, gx: Float = 0, gy: Float = 0, n: Float = 0
                            withUnsafeMutableBytes(of: &S) { raw in
                                let v = raw.baseAddress!.assumingMemoryBound(to: Float.self)
                                for j in 0..<5 {
                                    let a = q + (oy + j * SUB) * (P + 1) + ox, b = a + SUB * (P + 1)
                                    var x0 = b[0] - a[0]
                                    for i in 0..<5 {
                                        let x1 = b[(i + 1) * SUB] - a[(i + 1) * SUB]
                                        let c = x1 - x0
                                        x0 = x1
                                        v[j * 5 + i] = c
                                        m += c
                                        gx += c * Float(i - 2)
                                        gy += c * Float(j - 2)
                                        n += c * c
                                    }
                                }
                            }
                            // 一様な明るさと傾きの分を除いた大きさ + ざらつき（点の明るさ 1 の分）
                            n += 25 * 81 - m * m / 25 - gx * gx / 50 - gy * gy / 50
                            let less = far * Float((ox - reach) * (ox - reach) + (oy - reach) * (oy - reach))
                            for ci in 0..<cand.count {
                                let t = tb.baseAddress! + ci * 4
                                let d = (t[0] * S.0 + t[1] * S.1 + t[2] * S.2 + t[3] * S.3).sum()
                                // 暗い模様は負・青の白い模様は正
                                if (d > 0) != (o.whiteOnBlue && cand[ci].id >= 45) { continue }
                                let r = d * d / (n * nb[ci]) - less
                                if r > bo[ci] {
                                    bo[ci] = r
                                    if keep { note(ci, ox - reach, oy - reach, abs(d) / nb[ci]) }
                                }
                                if r > top.fit { top = (r, ci, ox - reach, oy - reach, abs(d) / nb[ci]) }
                            }
                        } }
                    } } }
                }
                if keep {
                    let may = colorsMay(img, pl, rotated: rotated)
                    seen.append(Seen(s: s, plane: pl, paths: paths, fit: bestOf, at: bestAt, may: may))
                    continue
                }
                guard top.ci >= 0 else { continue }
                var second: Float = 0
                for ci in 0..<cand.count where ci != top.ci { second = max(second, bestOf[ci]) }
                let fit = Double(top.fit), gap = Double(top.fit - second), contrast = Double(top.contrast)
                let (id, rot) = cand[top.ci]
                trace.append((s, id, fit, gap, contrast, hypot(Double(top.dx), Double(top.dy))))
                if fit < o.fit || gap < o.margin || contrast < o.contrast { continue }
                if let m = marker(id, rot, pl, paths, top.dx, top.dy, look) { found.append((m, fit)) }
            }
            for r in resolve(seen, moving: last != nil) {
                let q = seen[r.at]
                let c = looks[q.s][r.ci]
                let o = q.at[r.ci]
                if let m = marker(c.id, c.rot, q.plane, q.paths, o.dx, o.dy, look) { found.append((m, r.fit)) }
            }
        }
        // 同じ ID が 2 か所なら、よく合う方
        var out: [LatticeMarker] = []
        for (i, f) in found.enumerated() where !found.enumerated().contains(where: { j, e in e.m.id == f.m.id && (e.score > f.score || (e.score == f.score && j < i)) }) { out.append(f.m) }
        return out
    }

    /// 見本と比べたマス 1 つ（貼った位置の表があるとき）
    private struct Seen {
        var s: Int
        var plane: Plane
        var paths: [(Double, Double)]
        var fit: [Float] // looks[s] ごとの合い方
        var at: [(dx: Int, dy: Int, contrast: Float)]
        var may: [Bool] // 面の色ごとに、このマスの色でありうるか
    }

    /// マスの本体の色から、明らかに違う面の色を外す（赤と橙・橙と黄のように近い色どうしは外さない）
    private func colorsMay(_ img: PixelImage, _ pl: Plane, rotated: Bool) -> [Bool] {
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

    /// マスごとの合い方から、どの ID かを決める: 色の合わない ID を外し、同じピースのほかのマスの合い方も足して、2 番目との差を見る。
    /// 貼った角度によっては、同じ色の別の ID とそっくりになる。差が足りないときは、前のコマでそこにあった ID がまだ合うなら、それにする
    private func resolve(_ seen: [Seen], moving: Bool) -> [(at: Int, ci: Int, fit: Double)] {
        var at = [Int](repeating: -1, count: 54)
        for (i, q) in seen.enumerated() { at[q.s] = i }
        let own = { (q: Seen, ci: Int) -> Float in q.may[self.looks[q.s][ci].id / 9] ? q.fit[ci] : 0 }
        var sums = seen.map { q in
            looks[q.s].indices.map { ci in
                mates[q.s].reduce(own(q, ci)) { sum, m in at[m.s] < 0 || m.ci[ci] < 0 ? sum : sum + own(seen[at[m.s]], m.ci[ci]) }
            }
        }
        let top = { (a: [Float]) -> (ci: Int, gap: Double) in
            let ci = a.indices.max { a[$0] < a[$1] }!
            var second: Float = 0
            for i in a.indices where i != ci { second = max(second, a[i]) }
            return (ci, Double(a[ci] - second))
        }
        // はっきり読めた ID は、ほかのマスにはない
        let clear = 0.2, tops = sums.map(top)
        let sure = Set(seen.indices.compactMap { n -> Int? in
            let q = seen[n], ci = tops[n].ci
            return tops[n].gap >= clear && Double(own(q, ci)) >= options.fit && Double(q.at[ci].contrast) >= options.contrast ? looks[q.s][ci].id : nil
        })
        for n in seen.indices where tops[n].gap < clear {
            for (i, l) in looks[seen[n].s].enumerated() where sure.contains(l.id) { sums[n][i] = 0 }
        }
        var out: [(at: Int, ci: Int, fit: Double)] = []
        kept.removeAll(keepingCapacity: true)
        for (n, q) in seen.enumerated() {
            var (ci, gap) = top(sums[n])
            if moving, let w = here(q.s) {
                kept.append((proj.p[q.s * 10], proj.p[q.s * 10 + 1], w.id, w.age + 1))
                if gap < options.margin {
                    let same = looks[q.s].indices.filter { looks[q.s][$0].id == w.id }.max { sums[n][$0] < sums[n][$1] }
                    if let i = same, Double(sums[n][ci] - sums[n][i]) < options.margin, Double(own(q, i)) >= options.fit { (ci, gap) = (i, options.margin) }
                }
            }
            let fit = Double(own(q, ci)), contrast = Double(q.at[ci].contrast)
            trace.append((q.s, looks[q.s][ci].id, fit, gap, contrast, hypot(Double(q.at[ci].dx), Double(q.at[ci].dy))))
            if fit < options.fit || gap < options.margin || contrast < options.contrast { continue }
            out.append((n, ci, fit))
        }
        return out
    }

    /// 1 つ前のコマで、マス s が写っていた所にあった ID
    private func here(_ s: Int) -> (x: Double, y: Double, id: Int, age: Int)? {
        if before.ok[s] == 0 { return nil }
        let p = proj.p + s * 10, x = before.p[s * 10], y = before.p[s * 10 + 1]
        let near = 0.3 * max(hypot(p[4] - p[2], p[5] - p[3]), hypot(p[6] - p[4], p[7] - p[5])) / MARKER_SIDE
        return was.first { hypot($0.x - x, $0.y - y) < near }
    }

    /// このコマで使うことにした読み（次のコマの「前にそこにあった ID」になる）。読めなかったマスの分は、しばらく引き継ぐ
    func saw(_ ms: [LatticeMarker]) {
        if placement == nil { return }
        was = ms.map { ((($0.corners[0] + $0.corners[4]) / 2, ($0.corners[1] + $0.corners[5]) / 2, $0.id, 0)) }
            + kept.filter { k in k.age < PatternReader.KEEP && !ms.contains { $0.id == k.id } }
    }

    /// 読めた模様 → マーカー（場所を細かく決めてから、今のシールの四隅で）
    private func marker(_ id: Int, _ rot: Int, _ pl: Plane, _ paths: [(Double, Double)], _ ox: Int, _ oy: Int, _ look: (Plane, Double, Double) -> Float) -> LatticeMarker? {
        let step = options.cell / Double(PatternReader.SUB)
        guard let (dx, dy) = settle(print(id, rot), paths, Double(ox) * step, Double(oy) * step, { look(pl, $0, $1) }) else { return nil }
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
        return LatticeMarker(id: id, corners: c, side: side)
    }

    /// 模様の場所を細かく決める: 写り = 明るさ + 傾き + 暗さ × 見本 をずれについて直線で近似して解く（3 回まで）
    private func settle(_ p: Print, _ paths: [(Double, Double)], _ dx0: Double, _ dy0: Double, _ look: (Double, Double) -> Float) -> (Double, Double)? {
        let sub = PatternReader.FINE, n = 5 * sub, E = PatternReader.EDGE, F = PatternReader.F, k = Double(sub) / Double(PatternReader.SUB)
        let step = options.cell / Double(sub)
        // 見本と、その左右・上下の傾き（ぶれの分だけ重ねる）
        var t = [SIMD8<Float>](repeating: SIMD8(), count: n * n)
        let w = 1 / Float(paths.count)
        p.fine.withUnsafeBufferPointer { f in
            for (dx, dy) in paths {
                let ox = E - Int((dx * k).rounded()), oy = E - Int((dy * k).rounded())
                for j in 0..<n { for i in 0..<n {
                    let a = (j + oy) * F + i + ox
                    if j + oy < 1 || j + oy >= F - 1 || i + ox < 1 || i + ox >= F - 1 { continue }
                    t[j * n + i] += SIMD8(0, 0, 0, f[a] * w, (f[a + 1] - f[a - 1]) * w / 2, (f[a + F] - f[a - F]) * w / 2, 0, 0)
                } }
            }
        }
        for j in 0..<n { for i in 0..<n {
            t[j * n + i][0] = 1
            t[j * n + i][1] = Float(i) / Float(n) - 0.5
            t[j * n + i][2] = Float(j) / Float(n) - 0.5
        } }
        // 見本どうしの積は、ずらしても同じ
        var A = [SIMD8<Float>](repeating: SIMD8(), count: 6)
        for f in t { for p in 0..<6 { A[p] += f * f[p] } }
        let M = A.map { a in (0..<6).map { Double(a[$0]) } }
        var dx = dx0, dy = dy0
        for _ in 0..<3 {
            var b = SIMD8<Float>()
            for j in 0..<n { for i in 0..<n {
                b += t[j * n + i] * look((Double(i) + 0.5 - Double(n) / 2) * step + dx, (Double(j) + 0.5 - Double(n) / 2) * step + dy)
            } }
            guard let r = solveLin(M, (0..<6).map { Double(b[$0]) }), abs(r[3]) > 1 else { return nil }
            // t(x − d) ≈ t − d·t'
            let u = -r[4] / r[3], v = -r[5] / r[3]
            let l = max(abs(u), abs(v)), c = l > 1.5 ? 1.5 / l : 1
            dx += u * c * step
            dy += v * c * step
            if l < 0.05 { break }
        }
        return hypot(dx - dx0, dy - dy0) > options.cell ? nil : (dx, dy)
    }
}

/// 枠ありのマーカー → 枠なしの模様も読んで足す（撮った順に 1 コマずつ）。姿勢の予測は、足した後の読みで回す自分の当てはめから
public final class PatternFollower {
    public let reader: PatternReader
    private let framed: Set<Int>
    public let tracker: LatticeTracker
    private var hist: [(t: Double, pose: LatticePose, turn: LatticeTurn?, start: Double)] = []
    private let finder: PatternFinder
    private var near: (x: Double, y: Double, pitch: Double)? // 最後に追えていたときの、キューブの真ん中とマスの間隔（画素）
    private var misses = 0
    /// かたまりから探した回数
    public private(set) var finds = 0
    /// 探すのにかかった時間の合計（ms）
    public private(set) var findMs = 0.0
    private var before = 0 // 1 つ前のコマで読めた枚数
    /// 最後の step の当てはめ
    public private(set) var out = LatticeOut(t: 0)
    /// 模様を読むのにかかった時間の合計（ms。当てはめは入らない）
    public private(set) var readMs = 0.0

    public init(cam: LatticeCamera, reader: PatternReader) {
        self.reader = reader
        framed = Set(0..<54).subtracting(reader.ids)
        tracker = LatticeTracker(cam: cam)
        finder = PatternFinder(side: 3 * reader.options.cell)
    }

    /// このコマの姿勢と層の予測（2 コマの動きを伸ばす）
    private func ahead(_ t: Double) -> (pose: LatticePose, turn: LatticeTurn?)? {
        guard let b = hist.last, t - b.t < 120 else { return nil }
        guard hist.count > 1, case let a = hist[hist.count - 2], b.t - a.t < 60 else { return (b.pose, b.turn) }
        let k = (t - b.t) / (b.t - a.t)
        let w = PatternFollower.log(mulRR(b.pose.R, [a.pose.R[0], a.pose.R[3], a.pose.R[6], a.pose.R[1], a.pose.R[4], a.pose.R[7], a.pose.R[2], a.pose.R[5], a.pose.R[8]])).map { $0 * k }
        let pose = LatticePose(R: orthonormal(mulRR(expRot(w), b.pose.R)), t: (0..<3).map { b.pose.t[$0] + (b.pose.t[$0] - a.pose.t[$0]) * k })
        var turn = b.turn
        if var tr = turn {
            var from = 0.0
            if let at = a.turn, a.start == b.start { from = at.angle }
            tr.angle += (tr.angle - from) * k
            turn = tr
        }
        return (pose, turn)
    }

    private static func log(_ R: [Double]) -> [Double] {
        let th = acos(min(1, max(-1, (R[0] + R[4] + R[8] - 1) / 2)))
        if th < 1e-9 { return [0, 0, 0] }
        let k = th / (2 * sin(th))
        return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k]
    }

    /// 戻り: 枠ありのマーカー（枠のない ID への読み違いは捨てる）+ 読めた模様
    public func step(_ t: Double, _ img: PixelImage, _ markers: [LatticeMarker], rotated: Bool = false) -> [LatticeMarker] {
        let t0 = DispatchTime.now().uptimeNanoseconds
        let sure = markers.filter { framed.contains($0.id) }
        var bare: [LatticeMarker] = []
        var seen = 0
        if let p = ahead(t) {
            let l = hist.last!
            bare = reader.read(img, tracker.cam, p.pose, p.turn, last: (l.pose, l.turn), taken: sure, rotated: rotated)
            seen = reader.trace.count
            // 急に読めなくなった: 動きの伸ばし方が違う（当てはめが「層の回り」と「体の回り」を取り替えたコマの後など）。動かないとした場所でも読む
            if 2 * (sure.count + bare.count) < before {
                let still = reader.read(img, tracker.cam, l.pose, l.turn, last: nil, taken: sure, rotated: rotated)
                if still.count > bare.count {
                    bare = still
                    seen = reader.trace.count
                }
            }
        }
        // 見失っている、または見えるはずの模様がほとんど読めない（姿勢が違う）: 姿勢を作り直して、模様が 2 枚以上多く読めたものに替える
        if tracker.lost(t) || sure.count + bare.count < 4 || Double(bare.count) < 0.25 * Double(seen) {
            var best: [LatticeMarker] = []
            let look = { (p: LatticePose) in
                let q = self.reader.read(img, self.tracker.cam, p, nil, last: nil, taken: sure, rotated: rotated)
                if q.count > best.count { best = q }
            }
            // 枠あり 1 枚ずつの姿勢から
            for m in sure { for p in posesFromMarker(tracker.cam, m).prefix(m.id % 9 == 4 ? 1 : 4) { look(p) } }
            // だめなら、かたまりの並びから（重いので 3 コマに 1 回。しばらく見つからなければ 48 コマに 1 回、大きさも決めずに）
            misses += 1
            if misses == 60 { near = nil }
            if best.count < 4 && misses % (misses < 60 ? 3 : 48) == 1 {
                finds += 1
                let t1 = DispatchTime.now().uptimeNanoseconds
                defer { findMs += Double(DispatchTime.now().uptimeNanoseconds - t1) / 1e6 }
                for p in finder.poses(img, tracker.cam, pitch: near?.pitch, near: near.map { ($0.x, $0.y) }, rotated: rotated) where best.count < 6 { look(p) }
            }
            if best.count >= bare.count + 2 && sure.count + best.count >= 4 {
                bare = best
                tracker.forget()
            }
        } else { misses = 0 }
        readMs += Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
        let ms = sure + bare
        reader.saw(ms)
        let r = tracker.step(t, ms, [])
        out = r
        before = ms.count
        if r.status == .track, let p = r.pose {
            let z = p.t[2], c = tracker.cam
            near = (c.cx + c.f * p.t[0] / z, c.cy + c.f * p.t[1] / z, c.f / z)
            hist.append((t, p, r.turn, r.turnStart))
            if hist.count > 2 { hist.removeFirst() }
        } else if r.status == .lost { hist.removeAll() }
        return ms
    }
}
