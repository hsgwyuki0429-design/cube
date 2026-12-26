// 枠なしのシールの読みを、撮った順に 1 コマずつ続ける: 次のコマの姿勢と層を予測して読み（PatternRead.swift）、外れたら別の姿勢で読み直し、
// 見失ったら 1 コマから探し直す（PatternFind.swift）
import Dispatch
import Foundation

/// 枠ありのマーカー → 枠なしの模様も読んで足す（撮った順に 1 コマずつ）。姿勢の予測は、足した後の読みで回す自分の当てはめから
public final class PatternFollower {
    public let reader: PatternReader
    private let framed: Set<Int>
    public let tracker: LatticeTracker
    private var hist: [(t: Double, pose: LatticePose, turn: LatticeTurn?, start: Double)] = []
    private let finder: PatternFinder
    private var guess: PatternGuess? // 次のコマの予測（答えの当てはめとは別に、早く動き出しを見つける）
    private var rival: (guess: PatternGuess, gain: Int, since: Double)? // 読める模様が少ないときの、もう 1 つの予測（gain: guess より多く読めた枚数の合計）
    private var near: (x: Double, y: Double, pitch: Double)? // 最後に追えていたときの、キューブの真ん中とマスの間隔（画素）
    private var misses = 0 // 続けて見失っているコマ
    private var poor = 0 // 続けて、見えるはずの模様が半分も読めないコマ
    /// かたまりから探した回数
    public private(set) var finds = 0
    /// 探すのにかかった時間の合計（ms）
    public private(set) var findMs = 0.0
    private var before = 0 // 1 つ前のコマで読めた枚数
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

    /// このコマの姿勢と層の予測（2 コマの動きを伸ばす）
    private func ahead(_ t: Double) -> (pose: LatticePose, turn: LatticeTurn?)? {
        guard let b = hist.last, t - b.t < 120 else { return nil }
        guard hist.count > 1, case let a = hist[hist.count - 2], b.t - a.t < 60 else { return (b.pose, b.turn) }
        let k = (t - b.t) / (b.t - a.t)
        let A = a.pose.R, back = [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]]
        let w = PatternGuess.log(mulRR(b.pose.R, back)).map { $0 * k }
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
        var img: PixelImage
        var sure: [LatticeMarker]
        var rotated: Bool
    }

    private func look(_ f: Frame, _ pose: LatticePose, _ turn: LatticeTurn?, last: (pose: LatticePose, turn: LatticeTurn?)?, only: UInt64 = .max) -> Got {
        let known = (0..<54).map { seen[QuarterTurns.place($0, turn)].id }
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

    /// 少し前まで読めていたのに読めないマスが 1 つの層（または、その層のほか全部）に集まっていたら、回り方の思い込みが違う（回り始めた・本当は
    /// 止まっている・体と層の取り違え）。読めている側はそのままに、読めない側だけを、層の角度を変えて読み直す
    private func turnAgain(_ f: Frame, _ g: Got, _ pose: LatticePose, _ turn: LatticeTurn?) -> (got: Got, pose: LatticePose, turn: LatticeTurn?, spin: Double)? {
        let q = Double.pi / 2, now = turn?.angle ?? 0
        let own = turn.map { (g.read & PatternFollower.layers[$0.axis * 3 + $0.layer + 1]).nonzeroBitCount } ?? 0
        // 読めたのが回っている層だけなら、層のほうを止まっていることにする（体の向きは決まらない）
        let loose = turn != nil && own == g.spots.count
        let pose = loose ? PatternGuess.still(pose, turn) : pose, flat = loose ? 0 : now - q * (now / q).rounded()
        // ここからは、マスを「いちばん近い 90° の位置」の番号で呼ぶ（層がちょうど 90° 回り終わったら、止まっているのと同じ）
        let bits = { (b: UInt64) in (0..<54).reduce(UInt64(0)) { b >> UInt64($1) & 1 == 0 ? $0 : $0 | 1 << UInt64(QuarterTurns.place($1, turn)) } }
        let read = bits(g.read), looked = bits(g.looked)
        let had = (0..<54).reduce(UInt64(0)) { f.t - seen[$1].t < 150 ? $0 | 1 << UInt64($1) : $0 }
        let miss = looked & had & ~read
        if miss.nonzeroBitCount < 2 || (f.t - tried.t < 60 && miss & ~tried.miss == 0) { return nil }
        // 読める側と読めない側がはっきり分かれる層から順に。層が 90° の位置の間にいるときは、その層だけ
        var order: [(k: Int, rest: Bool, bad: UInt64, gap: Double)] = []
        for k in 0..<9 {
            if let t = turn, own > 1, abs(flat) > 0.35, k != t.axis * 3 + t.layer + 1 { continue }
            let L = PatternFollower.layers[k]
            for rest in [false, true] {
                let bad = rest ? ~L : L, m = (miss & bad).nonzeroBitCount, r = (read & bad).nonzeroBitCount
                let r2 = (read & ~bad).nonzeroBitCount, m2 = (miss & ~bad).nonzeroBitCount
                if m < 2 || 2 * r > m || r2 < 2 || m2 > r2 { continue }
                order.append((k, rest, bad, Double(r2) / Double(r2 + m2) - Double(r) / Double(r + m) + 0.03 * Double(m)))
            }
        }
        order.sort { $0.gap > $1.gap }
        for (k, rest, bad, _) in order.prefix(3) {
            let axis = k / 3, layer = k % 3 - 1, own = turn.map { $0.axis == axis && $0.layer == layer } ?? false
            var best = Got(), at = 0.0, turns = 0, fits = 0
            // 角度の候補: 止まっている所から、およそ 11° おきに
            for i in 0..<8 {
                let a = Double((i + 1) / 2) * (i % 2 == 1 ? 1 : -1) * (q / 8)
                if abs(a - (own ? flat : 0)) < 0.05 { continue }
                let tr: LatticeTurn? = i == 0 ? nil : LatticeTurn(axis: axis, layer: layer, angle: a)
                // rest: 層の側が合っている。体を回して、層はそのままの向きに
                let p = rest ? LatticePose(R: orthonormal(mulRR(pose.R, PatternReader.axisRot(axis, (own ? flat : 0) - a))), t: pose.t) : pose
                let c = look(f, p, tr, last: nil, only: miss & bad)
                if c.count < 2 { continue }
                // 前に読めた ID が合う数（層が 90° 分ずれて見えていることもある）
                for n in [0, 1, -1, 2] {
                    let e = c.spots.filter { seen[QuarterTurns.place($0.s, axis, layer, -n)].id == $0.id }.count
                    if e > fits { (best, at, turns, fits) = (c, a, n, e) }
                }
                if 3 * fits > 2 * (miss & bad).nonzeroBitCount { break }
            }
            if fits < 2 || 3 * fits < (miss & bad).nonzeroBitCount { continue }
            // 見つけた形で全部を読み直す
            if turns != 0 { spin(axis, layer, turns) }
            quarter = (axis, layer, 0)
            let p = rest ? LatticePose(R: orthonormal(mulRR(pose.R, PatternReader.axisRot(axis, (own ? flat : 0) - at))), t: pose.t) : pose
            let tr: LatticeTurn? = at == 0 ? nil : LatticeTurn(axis: axis, layer: layer, angle: at)
            let all = look(f, p, tr, last: nil)
            if all.count <= g.count {
                if turns != 0 { spin(axis, layer, -turns) }
                quarter = turn.map { ($0.axis, $0.layer, QuarterTurns.count($0.angle)) }
                continue
            }
            let since = (0..<54).reduce(0.0) { miss & bad >> UInt64($1) & 1 != 0 ? max($0, seen[$1].t) : $0 }
            return (all, p, tr, own ? 0 : (at + Double(turns) * q) / max(4, f.t - since))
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
    public func step(_ t: Double, _ img: PixelImage, _ markers: [LatticeMarker], rotated: Bool = false) -> [LatticeMarker] {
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
            // 急に読めなくなった: 動きの伸ばし方が違う。動かないとした場所と、答えの当てはめを伸ばした場所でも読む
            if 2 * (sure.count + got.count) < before {
                for (q, l) in [((g.pose, g.turn), nil), (ahead(t), hist.last)] {
                    guard let q else { continue }
                    let c = look(f, q.pose, q.turn, last: l.map { ($0.pose, $0.turn) })
                    if c.count > got.count {
                        follow(q.turn)
                        got = c
                        from = q
                        guess = PatternGuess(g.t, q.pose, q.turn)
                    }
                }
            }
            if let g = turnAgain(f, got, from!.pose, from!.turn) {
                got = g.got
                from = (g.pose, g.turn)
                fresh = PatternGuess(t, g.pose, g.turn, spin: g.spin, got.spots, tracker.cam)
            }
        }
        if let b = from, t - tippedAt > 12, let p = tipped(got, b.pose, b.turn) {
            tippedAt = t
            let c = look(f, p, b.turn, last: nil)
            if c.count > got.count + 1 {
                got = c
                from = (p, b.turn)
                fresh = PatternGuess(t, p, b.turn, spin: 0, c.spots, tracker.cam)
            }
        }
        // 見失っている、または見えるはずの模様がほとんど読めない（姿勢が違う）: 姿勢を作り直して、模様が 2 枚以上多く読めたものに替える
        let seeable = got.looked.nonzeroBitCount - got.framed
        let bad = tracker.lost(t) || sure.count + got.count < 4 || 4 * got.count < seeable
        // 半分も読めないまま続く: 1 マスずれた・傾きの違う姿勢のまま、たまたま合う所だけを読んでいるかもしれない。ときどき探して比べる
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
            let wide = near == nil || bad && (misses > 60 || misses % 12 == 10)
            if !bad || best.count < 4 && misses % (misses > 300 ? 24 : misses > 60 ? 12 : near == nil ? 6 : 3) == 1 {
                finds += 1
                let t1 = DispatchTime.now().uptimeNanoseconds
                defer { findMs += Double(DispatchTime.now().uptimeNanoseconds - t1) / 1e6 }
                let at = wide ? nil : near
                for p in finder.poses(img, tracker.cam, pitch: at?.pitch, near: at.map { ($0.x, $0.y) }, like: wide ? nil : hist.last?.pose, rotated: rotated) where best.count < 6 || !bad { look(p) }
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
        reader.saw(ms)
        let r = tracker.step(t, ms, [])
        out = r
        before = ms.count
        for s in got.spots { seen[QuarterTurns.place(s.s, from?.turn)] = (t, s.id) }
        if fresh != nil { guess = fresh } else if guess != nil, let r = guess!.update(t, got.spots, tracker.cam), rival == nil { rival = (r, 0, t) }
        if let g = guess, t - g.t > 120 { guess = nil }
        if guess == nil || fresh != nil { rival = nil }
        if guess == nil, r.status == .track, let p = r.pose { guess = PatternGuess(t, p, r.turn) }
        if r.status == .track, let p = r.pose {
            let z = p.t[2], c = tracker.cam
            near = (c.cx + c.f * p.t[0] / z, c.cy + c.f * p.t[1] / z, c.f / z)
            hist.append((t, p, r.turn, r.turnStart))
            if hist.count > 2 { hist.removeFirst() }
        } else if r.status == .lost { hist.removeAll() }
        return ms
    }
}
