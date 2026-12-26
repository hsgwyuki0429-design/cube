// 枠なしの模様の読みから、次のコマの姿勢と層の角度を予測する（PatternFollow.swift が使う）。
// 予測から約 0.2 マスより外れた模様は読めないので、答え（Lattice.swift の当てはめ）が層の回し始めを認めるのを待っていると、その前に層が丸ごと
// 読めなくなる。ここでは「体は急に向きを変えない」を重しにして、読めた模様のわずかなずれから、どの層が回り始めたかを早く見つける。
// 予測にだけ使い、答えには使わない
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

/// 層を 90° ずつ回したときに、マスがどのマスの場所へ行くか
enum QuarterTurns {
    private static let map: [[[Int]]] = (0..<9).map { k in (0..<4).map { n in
        let R = PatternReader.axisRot(k / 3, Double(n) * .pi / 2)
        return (0..<54).map { s in
            if SLOTS[s].pos[k / 3] != k % 3 - 1 { return s }
            let c = mulRV(R, SLOTS[s].c)
            return (0..<54).min { a, b in dist(SLOTS[a].c, c) < dist(SLOTS[b].c, c) }!
        }
    } }

    private static func dist(_ a: [Double], _ b: [Double]) -> Double {
        let x: Double = a[0] - b[0], y: Double = a[1] - b[1], z: Double = a[2] - b[2]
        return x * x + y * y + z * z
    }

    static func count(_ angle: Double) -> Int { Int((angle / (.pi / 2)).rounded()) }
    static func place(_ s: Int, _ axis: Int, _ layer: Int, _ n: Int) -> Int { map[axis * 3 + layer + 1][n & 3][s] }
    /// 層が turn の角度のときに、マス s がいちばん近いマスの場所
    static func place(_ s: Int, _ turn: LatticeTurn?) -> Int { turn.map { place(s, $0.axis, $0.layer, count($0.angle)) } ?? s }
}

struct PatternGuess {
    /// 体の動きと層の回りの、1 コマ（240fps）での変わり方の幅（ラジアン・マスの間隔）
    static let bodyTurn = 0.02, bodyMove = 0.03, bodyDepth = 0.1, spinChange = 0.06, spinStart = 0.1
    /// 層が回っているとする答えの減点（いまの層・新しい層）。lone: その層の模様が 1 つしか読めていないとき（読み違い 1 つで層を回さない）
    static let keepCost = 2.0, startCost = 8.0, loneKeep = 6.0, loneStart = 14.0
    /// 読めた模様がこれより少ないコマでは、層が回り始めたとするもう 1 つの予測も（減点なしで rival より合うとき）
    static let few = 6, rival = 1.0
    /// 答えの場所から（ずれの幅の）4 倍より外れた模様は、説明できていない
    static let odd = 16.0
    /// 体の模様が読めなくても、層が回っているとしておく長さ（ms）
    static let hold = 25.0

    private(set) var t: Double
    private(set) var pose: LatticePose
    private(set) var turn: LatticeTurn?
    private var rested: Double // 回っている層のほかの模様を、最後に読めた時刻
    private var w = [0.0, 0.0, 0.0], v = [0.0, 0.0, 0.0], spin = 0.0 // 1 ms あたりの動き

    init(_ t: Double, _ pose: LatticePose, _ turn: LatticeTurn?) {
        self.t = t
        self.pose = pose
        self.turn = turn
        rested = t
    }

    /// 層のほうを止まっていることにしたときの、体の姿勢（マスは、いちばん近い 90° の位置の番号で呼ぶ）
    static func still(_ p: LatticePose, _ turn: LatticeTurn?) -> LatticePose {
        guard let t = turn else { return p }
        let q = Double.pi / 2
        return LatticePose(R: orthonormal(mulRR(p.R, PatternReader.axisRot(t.axis, t.angle - q * (t.angle / q).rounded()))), t: p.t)
    }

    static func fitted(_ p: LatticePose, _ turn: LatticeTurn?, _ spots: [PatternSpot], _ cam: LatticeCamera) -> LatticePose? {
        fit(spots, cam, p, turn, 0.01, 4, 0)?.pose
    }

    /// 読めた模様に合わせた姿勢と層から始める
    init(_ t: Double, _ pose: LatticePose, _ turn: LatticeTurn?, _ spots: [PatternSpot], _ cam: LatticeCamera) {
        self.init(t, pose, turn)
        guard let b = PatternGuess.fit(spots, cam, pose, turn, 0.3, 3, 0) else { return }
        (self.pose, self.turn) = (b.pose, b.turn)
    }

    /// 時刻 at の姿勢と層（動きをそのまま伸ばす）
    func ahead(_ at: Double) -> (pose: LatticePose, turn: LatticeTurn?) {
        let d = at - t
        var tr = turn
        tr?.angle += spin * d
        return (LatticePose(R: orthonormal(mulRR(expRot(w.map { $0 * d }), pose.R)), t: (0..<3).map { pose.t[$0] + v[$0] * d }), tr)
    }

    private struct Fit {
        var pose: LatticePose
        var turn: LatticeTurn?
        var score: Double
        var odd: Int? // 少し前にも読めたのに、この姿勢と層では説明できない模様（いちばん外れたものの番号）
    }

    /// 読めた模様（予測した姿勢で読んだもの）で、姿勢と層を直す。戻り: 答えのほかに並べて追う、別の層が回り始めたとする予測。説明できない模様があるときと、
    /// 読めた模様が少なくて、止まっている体の動きでも層の回し始めでも説明できるとき。free: いまの層が回っているとする減点をなしにする
    @discardableResult
    mutating func update(_ at: Double, _ spots: [PatternSpot], _ cam: LatticeCamera, free: Bool = false) -> PatternGuess? {
        let d = at - t
        if d <= 0 { return nil }
        let p = ahead(at), k = min(4, max(1, d / 4.17)), n = Double(spots.count)
        if spots.isEmpty {
            // 何も読めない: 動きを少しずつ止める
            (pose, turn, t) = (p.pose, p.turn, at)
            let slow = pow(0.85, k)
            w = w.map { $0 * slow }
            v = v.map { $0 * slow }
            spin *= slow
            return nil
        }
        let q = Double.pi / 2
        var best: Fit?
        let add = { (f: Fit?) in if let f, best == nil || f.score < best!.score { best = f } }
        let flat = p.turn.map { $0.angle - q * ($0.angle / q).rounded() } ?? 0
        let own = p.turn.map { tr in spots.filter { SLOTS[$0.s].pos[tr.axis] == tr.layer }.count } ?? 0
        if own < spots.count { rested = at }
        if let tr = p.turn { add(PatternGuess.fit(spots, cam, p.pose, tr, PatternGuess.spinChange * k, k, free ? 0 : own == 1 ? PatternGuess.loneKeep : PatternGuess.keepCost)) }
        // 90° の近くでは、そこで止まったか、ほかの層が回り始めたことも（マスは、いまの場所の番号で呼び直す）
        let weak = p.turn != nil && own < 2
        let here = weak || abs(flat) < 0.35 ? spots.map { PatternSpot(s: QuarterTurns.place($0.s, p.turn), id: $0.id, u: $0.u, v: $0.v, again: $0.again) } : []
        if weak || abs(flat) < 0.2 { add(PatternGuess.fit(here, cam, p.pose, nil, 0, k, 0)) }
        // まだ合わない模様がある: ほかの層が回り始めた
        if weak || abs(flat) < 0.35, best == nil || best!.score > 1.5 * n + 4 {
            for a in 0..<3 { for l in -1...1 where !(p.turn != nil && p.turn!.axis == a && p.turn!.layer == l) {
                add(PatternGuess.fit(here, cam, p.pose, LatticeTurn(axis: a, layer: l, angle: 0), PatternGuess.spinStart * k, k, here.filter { SLOTS[$0.s].pos[a] == l }.count == 1 ? PatternGuess.loneStart : PatternGuess.startCost))
            } }
        }
        // 読めるのが回っている層だけになって少したつ: 層と体のどちらが回っているかは決まらないので、止まっていることにする
        if p.turn != nil, spots.count > 2, at - rested > PatternGuess.hold {
            let all = spots.map { PatternSpot(s: QuarterTurns.place($0.s, p.turn), id: $0.id, u: $0.u, v: $0.v, again: $0.again) }
            if let b = PatternGuess.fit(all, cam, PatternGuess.still(p.pose, p.turn), nil, 0, k, 0) {
                self = PatternGuess(at, b.pose, nil)
                return nil
            }
        }
        guard let b = best else { return nil }
        var other: Fit?
        // 説明できない模様があれば、それを含む別の層が回り始めたのかもしれない（同じ軸の 2 つの層が少しずつずれて動くと、取り違える）
        let odd = abs(flat) < 0.35 ? b.odd.map { SLOTS[here[$0].s].pos } : nil
        if odd != nil || turn == nil && b.turn == nil && spots.count < PatternGuess.few {
            for a in 0..<3 { for l in -1...1 where odd?[a] ?? l == l && !(b.turn?.axis == a && b.turn?.layer == l) && here.contains(where: { SLOTS[$0.s].pos[a] != l }) {
                guard let f = PatternGuess.fit(here, cam, p.pose, LatticeTurn(axis: a, layer: l, angle: 0), PatternGuess.spinStart * k, k, 0) else { continue }
                if odd != nil ? f.odd != b.odd : f.score < b.score - PatternGuess.rival, f.score < other?.score ?? .infinity { other = f }
            } }
        }
        let rival = other.map { f in
            var r = self
            r.move(at, f)
            return r
        }
        move(at, b)
        return rival
    }

    private mutating func move(_ at: Double, _ b: Fit) {
        let d = at - t, R0 = pose.R, inv = [R0[0], R0[3], R0[6], R0[1], R0[4], R0[7], R0[2], R0[5], R0[8]]
        let dw = PatternGuess.log(mulRR(b.pose.R, inv)), dv = (0..<3).map { b.pose.t[$0] - pose.t[$0] }
        w = dw.map { $0 / d }
        v = dv.map { $0 / d }
        if let a = b.turn {
            let from = turn.map { $0.axis == a.axis && $0.layer == a.layer ? $0.angle : 0 } ?? 0
            spin = (a.angle - from) / d
        } else { spin = 0 }
        (pose, turn, t) = (b.pose, b.turn, at)
    }

    static func log(_ R: [Double]) -> [Double] {
        let th = acos(min(1, max(-1, (R[0] + R[4] + R[8] - 1) / 2)))
        if th < 1e-9 { return [0, 0, 0] }
        let k = th / (2 * sin(th))
        return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k]
    }

    /// 姿勢 p・層 turn のまわりで、読めた模様の真ん中に合わせる（体の動き 6 つと層の角度。予測から離れるほど減点。合わない模様は途中から効かなくする）
    private static func fit(_ spots: [PatternSpot], _ cam: LatticeCamera, _ p: LatticePose, _ turn: LatticeTurn?, _ spinWidth: Double, _ k: Double, _ cost: Double) -> Fit? {
        typealias V = SIMD3<Double>
        let free = turn != nil, n = free ? 7 : 6
        let pitch = cam.f / p.t[2], sigma2 = 0.015 * pitch * 0.015 * pitch + 0.09
        let prior = [bodyTurn, bodyTurn, bodyTurn, bodyMove, bodyMove, bodyDepth, spinWidth].map { 1 / ($0 * $0 * k * k) }
        var x = [Double](repeating: 0, count: 7)
        var R = p.R, tr = p.t, ang = turn?.angle ?? 0
        // 層にあるマスが 1 つもなければ、その層の角度は決まらない
        if free, !spots.contains(where: { SLOTS[$0.s].pos[turn!.axis] == turn!.layer }) { return nil }
        var score = 0.0, odd: Int?, most = PatternGuess.odd
        for it in 0..<4 {
            let last = it == 3, far = it == 0 ? 400.0 : 16.0
            var A = [Double](repeating: 0, count: 49), g = [Double](repeating: 0, count: 7)
            score = cost
            let e0 = V(R[0], R[3], R[6]), e1 = V(R[1], R[4], R[7]), e2 = V(R[2], R[5], R[8]), T = V(tr[0], tr[1], tr[2])
            let axis = free ? (turn!.axis == 0 ? e0 : turn!.axis == 1 ? e1 : e2) : V()
            let spun = free ? PatternReader.axisRot(turn!.axis, ang) : []
            for (i, sp) in spots.enumerated() {
                let sl = SLOTS[sp.s], moving = free && sl.pos[turn!.axis] == turn!.layer
                let c = moving ? mulRV(spun, sl.c) : sl.c
                let r = e0 * c[0] + e1 * c[1] + e2 * c[2], q = r + T
                if q.z < 1 { return nil }
                let f = cam.f / q.z, X = q.x / q.z, Y = q.y / q.z
                let eu = sp.u - cam.cx - cam.f * X, ev = sp.v - cam.cy - cam.f * Y
                let r2 = (eu * eu + ev * ev) / sigma2
                score += far * r2 / (far + r2)
                if last {
                    if sp.again && r2 > most { (odd, most) = (i, r2) }
                    continue
                }
                let we = far / (far + r2), wt = we * we / sigma2
                // 点の動き dq に対する写りの動き: du = f (dq.x − X dq.z)
                var ju = [Double](repeating: 0, count: 7), jv = ju
                // 体の回り w: dq = w × r
                ju[0] = f * (-X * r.y); jv[0] = f * (-r.z - Y * r.y)
                ju[1] = f * (r.z + X * r.x); jv[1] = f * (Y * r.x)
                ju[2] = f * (-r.y); jv[2] = f * r.x
                ju[3] = f; jv[4] = f
                ju[5] = -f * X; jv[5] = -f * Y
                if moving {
                    let m = V(axis.y * r.z - axis.z * r.y, axis.z * r.x - axis.x * r.z, axis.x * r.y - axis.y * r.x)
                    ju[6] = f * (m.x - X * m.z); jv[6] = f * (m.y - Y * m.z)
                }
                for i in 0..<n {
                    g[i] += wt * (ju[i] * eu + jv[i] * ev)
                    for j in i..<n { A[i * 7 + j] += wt * (ju[i] * ju[j] + jv[i] * jv[j]) }
                }
            }
            for i in 0..<n { score += prior[i] * x[i] * x[i] }
            if last { break }
            for i in 0..<n {
                A[i * 8] += prior[i]
                g[i] -= prior[i] * x[i]
            }
            guard let dx = solve(&A, g, n) else { return nil }
            for i in 0..<n { x[i] += dx[i] }
            R = orthonormal(mulRR(expRot([dx[0], dx[1], dx[2]]), R))
            tr = [tr[0] + dx[3], tr[1] + dx[4], tr[2] + dx[5]]
            if free { ang += dx[6] }
        }
        return Fit(pose: LatticePose(R: R, t: tr), turn: free ? LatticeTurn(axis: turn!.axis, layer: turn!.layer, angle: ang) : nil, score: score, odd: odd)
    }

    /// 対称な表（右上だけ）を解く
    static func solve(_ A: inout [Double], _ b: [Double], _ n: Int) -> [Double]? {
        var x = b
        // A = Uᵀ U
        for i in 0..<n {
            var d = A[i * 8]
            for k in 0..<i { d -= A[k * 7 + i] * A[k * 7 + i] }
            if !(d > 1e-12) { return nil }
            let r = d.squareRoot()
            A[i * 8] = r
            for j in (i + 1)..<max(n, i + 1) {
                var v = A[i * 7 + j]
                for k in 0..<i { v -= A[k * 7 + i] * A[k * 7 + j] }
                A[i * 7 + j] = v / r
            }
        }
        for i in 0..<n {
            for k in 0..<i { x[i] -= A[k * 7 + i] * x[k] }
            x[i] /= A[i * 8]
        }
        for i in stride(from: n - 1, through: 0, by: -1) {
            for k in (i + 1)..<max(n, i + 1) { x[i] -= A[i * 7 + k] * x[k] }
            x[i] /= A[i * 8]
        }
        return x
    }
}

