// 枠なしのシールの読みを、撮った順に 1 コマずつ続ける: 次のコマの姿勢と層を予測して読み（PatternRead.swift）、外れたら別の姿勢で読み直し、
// 見失ったら 1 コマから探し直す（PatternFind.swift）
import Dispatch
import Foundation

/// 枠ありのマーカー → 枠なしの模様も読んで足す（撮った順に 1 コマずつ）。姿勢の予測は、足した後の読みで回す自分の当てはめから
public final class PatternFollower {
    public let reader: PatternReader
    private let framed: Set<Int>
    public let tracker: LatticeTracker
    private let finder: PatternFinder
    private var guess: PatternGuess? // 次のコマの予測（答えの当てはめとは別に、早く動き出しを見つける）
    private var rival: (guess: PatternGuess, gain: Int, since: Double)? // 読める模様が少ないときの、もう 1 つの予測（gain: guess より多く読めた枚数の合計）
    private var misses = 0 // 続けて見失っているコマ
    private var poor = 0 // 続けて、見えるはずの模様が半分も読めないコマ
    /// かたまりから探した回数
    public private(set) var finds = 0
    /// 探すのにかかった時間の合計（ms）
    public private(set) var findMs = 0.0
    private var seen = [(t: Double, id: Int)](repeating: (-.infinity, -1), count: 54) // マスごとに、最後に読めた時刻と ID
    private var quarter: (Int, Int, Int)? // seen の番号が合っている層の位置（軸・層・90° の何回分）
    private var tippedAt = -Double.infinity // tipped を最後に試した時刻
    private var tried = (t: -Double.infinity, miss: UInt64(0)) // turnAgain で見つからなかったときの、読めないマス
    /// 層ごとのマス（軸 * 3 + 層 + 1）
    private static let layers: [UInt64] = (0..<9).map { k in
        var bits: UInt64 = 0
        for s in 0..<54 where SLOTS[s].pos[k / 3] == k % 3 - 1 { bits |= 1 << UInt64(s) }
        return bits
    }
    /// 最後の step の当てはめ
    public private(set) var out = LatticeOut(t: 0)
    /// 模様を読むのにかかった時間の合計（ms。当てはめは入らない）
    public private(set) var readMs = 0.0

    public init(cam: LatticeCamera, reader: PatternReader) {
        self.reader = reader
        framed = Set(0..<54).subtracting(reader.ids)
        tracker = LatticeTracker(cam: cam)
        finder = PatternFinder(ids: reader.ids, codes: reader.codes, cell: reader.options.cell, whiteOnBlue: reader.options.whiteOnBlue, any: reader.placed)
    }

    /// 1 つの姿勢で読んだもの
    private struct Got {
        var marks: [LatticeMarker] = []
        var spots: [PatternSpot] = [] // 読めたマス。枠ありのマーカー（marks には入れない）も
        var read: UInt64 = 0 // 読めたマス（枠ありも）
        var looked: UInt64 = 0 // 見たマス（枠ありも）
        var framed = 0 // そのうち枠ありの数
        var count: Int { marks.count }
    }

    private struct Frame {
        var t: Double
        var img: YUVImage
        var sure: [LatticeMarker]
        var rotated: Bool
    }

    private func look(_ f: Frame, _ pose: LatticePose, _ turn: LatticeTurn?, last: (pose: LatticePose, turn: LatticeTurn?)?, only: UInt64 = .max) -> Got {
        // 前のコマから続けて見ているときは、マスごとの、少し前に読めた ID も手がかりに
        let known = last.map { _ in (0..<54).map { s in
            let k = seen[QuarterTurns.place(s, turn)]
            return f.t - k.t < 100 ? k.id : -1
        } }
        var g = Got(marks: reader.read(f.img, tracker.cam, pose, turn, last: last, taken: f.sure, rotated: f.rotated, only: only, known: known))
        g.spots = reader.spots
        for s in reader.looked { g.looked |= 1 << UInt64(s) }
        // 枠ありのマーカーは、いちばん近いマスに
        for m in f.sure {
            let u = (m.corners[0] + m.corners[2] + m.corners[4] + m.corners[6]) / 4, v = (m.corners[1] + m.corners[3] + m.corners[5] + m.corners[7]) / 4
            var at = -1, most = 0.35 * m.side / MARKER_SIDE
            for s in 0..<54 where markerKind(s) == markerKind(m.id) {
                let sl = SLOTS[s], spun = turn.map { sl.pos[$0.axis] == $0.layer ? PatternReader.axisRot($0.axis, $0.angle) : nil } ?? nil
                let c = mulRV(pose.R, spun.map { mulRV($0, sl.c) } ?? sl.c), n = mulRV(pose.R, spun.map { mulRV($0, sl.n) } ?? sl.n)
                let q = (c[0] + pose.t[0], c[1] + pose.t[1], c[2] + pose.t[2]), cam = tracker.cam
                if q.2 < 1 || n[0] * q.0 + n[1] * q.1 + n[2] * q.2 > 0 { continue }
                let d = hypot(cam.cx + cam.f * q.0 / q.2 - u, cam.cy + cam.f * q.1 / q.2 - v)
                if d < most { (at, most) = (s, d) }
            }
            if at < 0 || g.looked >> UInt64(at) & 1 != 0 { continue }
            g.spots.append(PatternSpot(s: at, id: m.id, u: u, v: v))
            g.looked |= 1 << UInt64(at)
            g.framed += 1
        }
        for s in g.spots { g.read |= 1 << UInt64(s.s) }
        return g
    }

    /// 層の角度がいちばん近い 90° の位置を変えたら、マスの覚えも回す
    private func follow(_ turn: LatticeTurn?) {
        let k = turn.map { ($0.axis, $0.layer, QuarterTurns.count($0.angle)) }
        if let k, let o = quarter, k.0 == o.0, k.1 == o.1, k.2 != o.2 { spin(k.0, k.1, k.2 - o.2) }
        quarter = k
    }

    private func spin(_ axis: Int, _ layer: Int, _ n: Int) {
        let old = seen
        for s in 0..<54 { seen[QuarterTurns.place(s, axis, layer, n)] = old[s] }
    }

    /// 少し前まで読めていたのに読めないマスが 1 つの層に集まっていたら、その層の回り方の思い込みが違う（回り始めた・本当は止まっている）。
    /// 姿勢はそのままに、その層だけを、角度を変えて読み直す
    private func turnAgain(_ f: Frame, _ g: Got, _ pose: LatticePose, _ turn: LatticeTurn?) -> (got: Got, turn: LatticeTurn?)? {
        let q = Double.pi / 2, now = turn?.angle ?? 0, flat = now - q * (now / q).rounded()
        // ここからは、マスを「いちばん近い 90° の位置」の番号で呼ぶ（層がちょうど 90° 回り終わったら、止まっているのと同じ）
        let bits = { (b: UInt64) in (0..<54).reduce(UInt64(0)) { b >> UInt64($1) & 1 == 0 ? $0 : $0 | 1 << UInt64(QuarterTurns.place($1, turn)) } }
        let read = bits(g.read), had = (0..<54).reduce(UInt64(0)) { f.t - seen[$1].t < 150 ? $0 | 1 << UInt64($1) : $0 }
        let miss = bits(g.looked) & had & ~read
        if miss.nonzeroBitCount < 2 || (f.t - tried.t < 60 && miss & ~tried.miss == 0) { return nil }
        // 読める側と読めない側がはっきり分かれる層から順に。90° の位置の間にいる層が読めていれば、その層だけ
        let sure = turn.map { (g.read & PatternFollower.layers[$0.axis * 3 + $0.layer + 1]).nonzeroBitCount > 1 } ?? false
        var order: [(k: Int, gap: Double)] = []
        for k in 0..<9 {
            if let t = turn, sure, abs(flat) > 0.35, k != t.axis * 3 + t.layer + 1 { continue }
            let L = PatternFollower.layers[k]
            let m = (miss & L).nonzeroBitCount, r = (read & L).nonzeroBitCount, m2 = (miss & ~L).nonzeroBitCount, r2 = (read & ~L).nonzeroBitCount
            if m < 2 || 2 * r > m || r2 < 2 || m2 > r2 { continue }
            order.append((k, Double(r2) / Double(r2 + m2) - Double(r) / Double(r + m) + 0.03 * Double(m)))
        }
        order.sort { $0.gap > $1.gap }
        for (k, _) in order.prefix(3) {
            let axis = k / 3, layer = k % 3 - 1, own = turn.map { $0.axis == axis && $0.layer == layer } ?? false
            let lost = miss & PatternFollower.layers[k], n = lost.nonzeroBitCount
            var at = 0.0, turns = 0, fits = 0
            // 角度の候補: 止まっている所から、およそ 11° おきに
            for i in 0..<8 {
                let a = Double((i + 1) / 2) * (i % 2 == 1 ? 1 : -1) * (q / 8)
                if abs(a - (own ? flat : 0)) < 0.05 { continue }
                let c = look(f, pose, i == 0 ? nil : LatticeTurn(axis: axis, layer: layer, angle: a), last: nil, only: lost)
                if c.count < 2 { continue }
                // 前に読めた ID が合う数（層が 90° 分ずれて見えていることもある）
                for n in [0, 1, -1, 2] {
                    let e = c.spots.filter { seen[QuarterTurns.place($0.s, axis, layer, -n)].id == $0.id }.count
                    if e > fits { (at, turns, fits) = (a, n, e) }
                }
                if 3 * fits > 2 * n { break }
            }
            if fits < 2 || 3 * fits < n { continue }
            // 見つけた角度で全部を読み直す
            let tr: LatticeTurn? = at == 0 ? nil : LatticeTurn(axis: axis, layer: layer, angle: at)
            let all = look(f, pose, tr, last: nil)
            if all.count <= g.count { continue }
            if turns != 0 { spin(axis, layer, turns) }
            quarter = (axis, layer, 0)
            return (all, tr)
        }
        tried = (f.t, miss)
        return nil
    }

    /// 1 つの面だけが読めるときの、もう 1 つの傾き（平らな面は、手前と奥を入れ替えた傾きでもほとんど同じに写る）
    private func tipped(_ g: Got, _ pose: LatticePose, _ turn: LatticeTurn?) -> LatticePose? {
        guard let a = g.spots.first, g.count > 2 else { return nil }
        let n = { (s: Int) in turn.map { SLOTS[s].pos[$0.axis] == $0.layer ? mulRV(PatternReader.axisRot($0.axis, $0.angle), SLOTS[s].n) : SLOTS[s].n } ?? SLOTS[s].n }
        let N = n(a.s)
        if g.spots.contains(where: { let m = n($0.s); return m[0] * N[0] + m[1] * N[1] + m[2] * N[2] < 0.95 }) { return nil }
        // 面の真ん中 c のまわりで、向き m を、見ている向き v の反対側へ倒す
        let m = mulRV(pose.R, N), o = mulRV(pose.R, N.map { $0 * 1.5 }), c = (0..<3).map { o[$0] + pose.t[$0] }
        let l = (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).squareRoot(), v = c.map { -$0 / l }
        let x = [m[1] * v[2] - m[2] * v[1], m[2] * v[0] - m[0] * v[2], m[0] * v[1] - m[1] * v[0]]
        let sin = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).squareRoot()
        if sin < 0.05 { return nil }
        let k = 2 * asin(min(1, sin)) / sin, R = orthonormal(mulRR(expRot(x.map { $0 * k }), pose.R)), o2 = mulRV(R, N.map { $0 * 1.5 })
        return PatternGuess.fitted(LatticePose(R: R, t: (0..<3).map { c[$0] - o2[$0] }), turn, g.spots, tracker.cam)
    }

    /// 戻り: 枠ありのマーカー（枠のない ID への読み違いは捨てる）+ 読めた模様
    public func step(_ t: Double, _ img: YUVImage, _ markers: [LatticeMarker], rotated: Bool = false) -> [LatticeMarker] {
        let t0 = DispatchTime.now().uptimeNanoseconds
        let sure = markers.filter { framed.contains($0.id) }
        let f = Frame(t: t, img: img, sure: sure, rotated: rotated)
        var got = Got(), from: (pose: LatticePose, turn: LatticeTurn?)?
        var fresh: PatternGuess?
        if let g = guess, t - g.t < 120 {
            let p = g.ahead(t)
            follow(p.turn)
            got = look(f, p.pose, p.turn, last: (g.pose, g.turn))
            from = p
            // もう 1 つの予測の方がよく読めるようになったら、そちらに替える
            if var r = rival {
                let q = r.guess.ahead(t), c = look(f, q.pose, q.turn, last: (r.guess.pose, r.guess.turn))
                r.gain += c.count - got.count
                rival = r.gain < -1 || t - r.since > 200 ? nil : r
                if r.gain > 1 {
                    follow(q.turn)
                    (got, from, guess, rival) = (c, q, r.guess, nil)
                } else if rival != nil { rival!.guess.update(t, c.spots, tracker.cam, free: true) }
            }
            if let g = turnAgain(f, got, from!.pose, from!.turn) {
                got = g.got
                fresh = PatternGuess(t, from!.pose, g.turn, got.spots, tracker.cam)
                from!.turn = g.turn
            }
        }
        if let b = from, t - tippedAt > 12, let p = tipped(got, b.pose, b.turn) {
            tippedAt = t
            let c = look(f, p, b.turn, last: nil)
            if c.count > got.count + 1 {
                got = c
                from = (p, b.turn)
                fresh = PatternGuess(t, p, b.turn, c.spots, tracker.cam)
            }
        }
        // 見失っている: 姿勢を作り直して、模様が 2 枚以上多く読めたものに替える
        let seeable = got.looked.nonzeroBitCount - got.framed
        let bad = tracker.lost(t) || sure.count + got.count < 4
        // 4 枚は読めているが、見えるはずの半分に届かないまま続く: たいていは指で隠れているだけ。まれに、1 マスずれた・傾きの違う姿勢のまま、
        // たまたま合う所だけを読んでいるので、ときどき探して、いちばん良い 1 つとだけ比べる
        poor = 2 * got.count < seeable ? poor + 1 : 0
        if bad || poor % 12 == 8 {
            var best = Got()
            var bestAt: LatticePose?
            let look = { (p: LatticePose) in
                let q = self.look(f, p, nil, last: nil)
                if q.count > best.count { (best, bestAt) = (q, p) }
            }
            // 枠あり 1 枚ずつの姿勢から
            for m in sure { for p in posesFromMarker(tracker.cam, m).prefix(m.id % 9 == 4 ? 1 : 4) { look(p) } }
            // だめなら、1 コマから探す（重いので間をあける。はじめは前に見えていた所の近くを、ときどきと、しばらく見つからなければ画面の全体を）
            if bad { misses += 1 }
            // 最後に追えていたときの、キューブの真ん中とマスの間隔（画素）
            let near = tracker.pose.map { p in (x: tracker.cam.cx + tracker.cam.f * p.t[0] / p.t[2], y: tracker.cam.cy + tracker.cam.f * p.t[1] / p.t[2], pitch: tracker.cam.f / p.t[2]) }
            let wide = near == nil || bad && (misses > 60 || misses % 12 == 10)
            if !bad || best.count < 4 && misses % (misses > 300 ? 24 : misses > 60 ? 12 : near == nil ? 6 : 3) == 1 {
                finds += 1
                let t1 = DispatchTime.now().uptimeNanoseconds
                defer { findMs += Double(DispatchTime.now().uptimeNanoseconds - t1) / 1e6 }
                let at = wide ? nil : near
                for p in finder.poses(img, tracker.cam, pitch: at?.pitch, near: at.map { ($0.x, $0.y) }, rotated: rotated, keep: bad ? 6 : 1) where best.count < 6 || !bad { look(p) }
            }
            if best.count >= got.count + (bad ? 2 : 3) && sure.count + best.count >= 4 {
                got = best
                tracker.forget()
                guess = nil
                fresh = nil
                seen = [(t: Double, id: Int)](repeating: (-.infinity, -1), count: 54)
                quarter = nil
                from = bestAt.map { ($0, nil) }
            }
        }
        if !bad { misses = 0 }
        readMs += Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
        let ms = sure + got.marks
        let r = tracker.step(t, ms, [])
        out = r
        for s in got.spots { seen[QuarterTurns.place(s.s, from?.turn)] = (t, s.id) }
        if fresh != nil { guess = fresh } else if guess != nil, let r = guess!.update(t, got.spots, tracker.cam), rival == nil { rival = (r, 0, t) }
        if let g = guess, t - g.t > 120 { guess = nil }
        if guess == nil || fresh != nil { rival = nil }
        if guess == nil, r.status == .track, let p = r.pose { guess = PatternGuess(t, p, r.turn) }
        return ms
    }
}
