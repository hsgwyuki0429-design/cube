// 色付き ArUco マーカー（3×3 の符号・黒い枠）の専用の検出を Swift に移したもの（src/aruco/quadDetect.ts と同じ手順・同じ値）。
// 240fps のライブで読むための試し（docs/native.md の「Swift で読む」）。手順:
//   1. 明るさ max(R, G, B) を窓ごとに二値化する（まわりの平均より C 以上暗い）
//   2. 暗い画素を行ごとの連なり（ラン）にして連結成分をまとめる
//   3. 大きさの合う成分の縁から四隅を決め、マスの中心の明暗を直接読んで符号を照らす
// 結果は JS と同じ（tests/debug/nativeDetect.debug.test.ts の書き出した画像で、Tests/CubeDetectTests が照合する）
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

public struct Marker {
    public var id: Int
    public var corners: [Double] // x0,y0..x3,y3（マーカーの左上・右上・右下・左下）
    public var side: Double
    public var angle: Double
    public var rgb: [Int]
    public var contrastGray: Int
    public var contrastMax: Int
    public var fit: Double
}

public struct QuadOptions {
    public var windows: [Int] = [11, 5, 15]
    public var c: Int = 7
    public var minSide: Double = 9
    public var maxSide: Double = 160
    public var minFit: Double = 0.85
    public var borderErrors: Int = 2
    public var weakFit: Double = 2
    public var refineTol: Double = 0.06
    public var refine: Bool = true
    /// ID の読めない四角も集める（unread。src/aruco/quadDetect.ts の QuadOptions.unread と同じ）
    public var unread: Bool = false
    public init() {}
}

/// ID の読めない四角（黒い枠のある四角い模様に見えるが、符号が読めない・枠が欠けた・細くつぶれた）。src/aruco/quadDetect.ts の UnreadQuad
public struct UnreadQuad {
    public var corners: [Double] // 四隅（画像の座標で時計回り）
    public var side: Double
    public init(corners: [Double], side: Double) { self.corners = corners; self.side = side }
}

public struct QuadStats {
    public var runs = 0
    public var components = 0
    public var candidates = 0
    public var decoded = 0
    // 段ごとの時間（ms。detect のたびに 0 から）: 明るさの面・二値化・ラン・連結成分・候補（四隅・符号・合わせ直し）
    public var msLuma = 0.0
    public var msThresh = 0.0
    public var msRuns = 0.0
    public var msComp = 0.0
    public var msCand = 0.0
}

#if os(WASI)
@inline(__always) func nowMs() -> Double { 0 } // Web 版（native/web）では測らない（JS の側で測る）
#else
@inline(__always) func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
#endif

private let SHARP = 0.4
private let SURE_FIT = 0.97
private let MAX_WIN = 15

/// JS の Math.round と同じ（.5 は大きい方へ）
@inline(__always) func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }

// 四隅（順番つき）と射影変換。候補 1 つごとに何度も作るので、配列（作るたびにメモリを取る）にしない
private struct Quad {
    var x = SIMD4<Double>(repeating: 0)
    var y = SIMD4<Double>(repeating: 0)
    var cx: Double { (x[0] + x[1] + x[2] + x[3]) / 4 }
    var cy: Double { (y[0] + y[1] + y[2] + y[3]) / 4 }
    @inline(__always) func edge(_ k: Int) -> Double { hypot(x[(k + 1) & 3] - x[k], y[(k + 1) & 3] - y[k]) }
    var side: Double { edge(0) / 4 + edge(1) / 4 + edge(2) / 4 + edge(3) / 4 }
    func turned(_ rot: Int) -> Quad {
        var o = Quad()
        for k in 0..<4 {
            o.x[k] = x[(k + rot) & 3]
            o.y[k] = y[(k + rot) & 3]
        }
        return o
    }
    /// x0,y0..x3,y3
    var list: [Double] { [x[0], y[0], x[1], y[1], x[2], y[2], x[3], y[3]] }
}

/// 単位正方形 → 四角（[a b c; d e f; g h 1]）
private struct Homography { var a, b, c, d, e, f, g, h: Double }

/// 四隅を 0.1 画素に丸めて、マスの点を読んだ様子
private struct Look {
    var q: Quad
    var rgb = (r: 0, g: 0, b: 0)
    var gray = 0
    var max = 0
    var fit = 0.0
}

private final class Found {
    var m: Marker
    var weak = false
    init(_ m: Marker) { self.m = m }
}

public final class QuadDetector {
    public let options: QuadOptions
    public private(set) var stats = QuadStats()
    private var table = [Int32](repeating: -1, count: 512) // 符号 → id * 4 + 回した回数
    private let bits: [[UInt8]]
    // 二値化
    private var vs = 0
    private var stride = 0
    private var v: [UInt8] = []
    private var sums: [UInt16] = []
    private var dark: [UInt8] = []
    private var words: [UInt32] = []
    private var reg = Region(x: 0, y: 0, w: 0, h: 0)
    // ラン・成分
    private var runX0: [Int32] = []
    private var runX1: [Int32] = []
    private var runY: [Int32] = []
    private var rowStart: [Int32] = []
    private var parent: [Int32] = []
    private var stat: [Int32] = []
    private var next: [Int32] = []
    private var tail: [Int32] = []
    private var lx: [Int32] = []
    private var rx: [Int32] = []
    private var ys: [Int32] = []
    private var hx: [Double] = []
    private var hy: [Double] = []
    private var seen: [Double] = []
    private var weakCount = 0
    /// options.unread: 直前の detect で集めた ID の読めない四角（JS と同じく、小さすぎる切り出しで何もしなかったときは前のまま）
    public private(set) var unread: [UnreadQuad] = []
    private var unreadRaw: [UnreadQuad] = []
    private var weakList: [Found] = [] // 枠が欠けて読めたマーカー（JS の weak の Set と同じ順）
    private var val = [Int](repeating: 0, count: 25)
    // 成分の代表のラン（小さい順）と、候補 1 つごとの作業場所（作り直さない）
    private var roots: [Int32] = []
    private var idx: [Int] = []
    private var hullA: [Double] = []
    /// マスごとに 3 点（中心と ±0.2 マス）の、マーカーの辺を 1 とした位置。15 個
    private let grid = UnsafeMutablePointer<Double>.allocate(capacity: 15)
    private let work = UnsafeMutablePointer<Double>.allocate(capacity: 90)
    private let points = UnsafeMutablePointer<Int32>.allocate(capacity: 450)
    private let pointMax = UnsafeMutablePointer<Int32>.allocate(capacity: 225)
    private let pointLight = UnsafeMutablePointer<Bool>.allocate(capacity: 225)

    deinit {
        grid.deallocate()
        work.deallocate()
        points.deallocate()
        pointMax.deallocate()
        pointLight.deallocate()
    }

    public init(codes: [Int] = UNIQUE54_CODES, options: QuadOptions = QuadOptions()) {
        precondition(options.windows.allSatisfy { $0 <= MAX_WIN && $0 % 2 == 1 && $0 >= 3 }, "二値化の窓は 3〜15 の奇数")
        self.options = options
        bits = codes.map(markerBits)
        for c in 0..<5 { for k in 0..<3 { grid[c * 3 + k] = (Double(c) + 0.5 + Double(k - 1) * 0.2) / 5 } }
        work.initialize(repeating: 0, count: 90)
        points.initialize(repeating: 0, count: 450)
        pointMax.initialize(repeating: 0, count: 225)
        pointLight.initialize(repeating: false, count: 225)
        for (id, code) in codes.enumerated() {
            var x = code
            for rot in 0..<4 {
                if table[x] < 0 { table[x] = Int32(id * 4 + rot) }
                x = rotCode(x, 3)
            }
        }
    }

    /// region: 画像のこの部分だけで検出する。角の座標は画像全体の座標で返す
    public func detect(_ img: PixelImage, region: Region? = nil) -> [Marker] {
        // 画素を読む所を画像の種類ごとのコードにする（PixelImage のままだと 1 点ごとに呼び先を引く）
        if let yuv = img as? YUVImage { return run(yuv, region: region) }
        if let packed = img as? PackedImage { return run(packed, region: region) }
        return run(img, region: region)
    }

    private func run<Img: PixelImage>(_ img: Img, region: Region?) -> [Marker] {
        let r = region ?? Region(x: 0, y: 0, w: img.width, h: img.height)
        stats = QuadStats()
        if r.w < 24 || r.h < 24 { return [] }
        layout(r.w, r.h)
        reg = r
        let t0 = nowMs()
        v.withUnsafeMutableBufferPointer { img.fillMax($0.baseAddress!, vs: vs, region: r) }
        stats.msLuma = nowMs() - t0
        if rowStart.count < r.h + 1 { rowStart = [Int32](repeating: 0, count: r.h + 1) }
        var order: [Int] = [] // 見つけた ID の順（JS の Map と同じ）
        var found: [Int: [Found]] = [:]
        seen.removeAll(keepingCapacity: true)
        unreadRaw.removeAll(keepingCapacity: true)
        for win in options.windows { pass(img, r, win, &found, &order) }
        var out: [Marker] = []
        for id in order { for f in found[id]! where !f.weak { out.append(f.m) } }
        if options.unread { unread = collectUnread(out, weakList.map { $0.m }) }
        weakList.removeAll(keepingCapacity: true)
        return out
    }

    // ID の読めない四角: 読めたマーカーと重ならないもの（JS の collectUnread と同じ）
    private func collectUnread(_ read: [Marker], _ weak: [Marker]) -> [UnreadQuad] {
        func cen(_ c: [Double]) -> (Double, Double) { ((c[0] + c[2] + c[4] + c[6]) / 4, (c[1] + c[3] + c[5] + c[7]) / 4) }
        var taken: [(c: (Double, Double), side: Double)] = read.map { (cen($0.corners), $0.side) }
        var out: [UnreadQuad] = []
        let sides = read.map { $0.side }.sorted()
        let med = sides.isEmpty ? 0 : sides[sides.count >> 1]
        for q in weak.map({ UnreadQuad(corners: $0.corners, side: $0.side) }) + unreadRaw {
            if med != 0 && (q.side < med * 0.6 || q.side > med * 1.5) { continue }
            let c = cen(q.corners)
            if taken.contains(where: { hypot($0.c.0 - c.0, $0.c.1 - c.1) < max($0.side, q.side) * 0.5 }) { continue }
            taken.append((c, q.side))
            out.append(q)
        }
        return out
    }

    // 符号は読めないが、マーカーらしい（5×5 の点で、縁が暗く中に明るい点が少しある）四角か（JS の looksLikeMarker と同じ）
    private func looksLikeMarker<Img: PixelImage>(_ img: Img, _ q: Quad) -> Bool {
        guard let H = squareToQuad(q) else { return false }
        let W = img.width
        let Hh = img.height
        var lo = 255
        var hi = 0
        for k in 0..<25 {
            let u = (Double(k % 5) + 0.5) / 5
            let vv = (Double(k / 5) + 0.5) / 5
            let den = H.g * u + H.h * vv + 1
            let xi = JSMath.round((H.a * u + H.b * vv + H.c) / den)
            let yi = JSMath.round((H.d * u + H.e * vv + H.f) / den)
            if xi < 0 || yi < 0 || xi >= Double(W) || yi >= Double(Hh) { return false }
            let c = img.rgb(Int(xi), Int(yi))
            let m = c.r > c.g ? (c.r > c.b ? c.r : c.b) : c.g > c.b ? c.g : c.b
            val[k] = m
            if m < lo { lo = m }
            if m > hi { hi = m }
        }
        if hi - lo < 30 { return false }
        let thr = Double(lo + hi) / 2
        var border = 0
        var inBright = 0
        for k in 0..<25 {
            let rr = k / 5
            let cc = k % 5
            let edge = rr == 0 || cc == 0 || rr == 4 || cc == 4
            if Double(val[k]) > thr {
                if edge { border += 1 } else { inBright += 1 }
            }
        }
        return border <= 4 && inBright >= 1 && inBright <= 8
    }

    // ---- 二値化（src/aruco/quadDetect.ts の JsThresholder と同じ答え）----
    private func layout(_ w: Int, _ h: Int) {
        vs = ((w + 15) >> 3) << 3
        stride = ((w + 39) >> 5) << 2
        if v.count < vs * h { v = [UInt8](repeating: 0, count: vs * h) }
        let n = (stride >> 2) * h
        if words.count < n { words = [UInt32](repeating: 0, count: n) }
    }

    /// 試験用: 明るさの面 lum（幅 w）を窓 win で二値化した 0/1（1 = 暗い）
    func thresholdForTest(_ lum: [UInt8], w: Int, h: Int, win: Int, c: Int) -> [UInt8] {
        layout(w, h)
        reg = Region(x: 0, y: 0, w: w, h: h)
        for y in 0..<h { for x in 0..<vs { v[y * vs + x] = x < w ? lum[y * w + x] : 0 } }
        threshold(win, c)
        let sw = stride >> 2
        var out = [UInt8](repeating: 0, count: w * h)
        for y in 0..<h {
            for x in 0..<w where words[y * sw + (x >> 5)] & (UInt32(1) << UInt32(x & 31)) != 0 { out[y * w + x] = 1 }
        }
        return out
    }

    // 窓の合計は最大 15×15×255 = 57,375 で 16 ビットに収まる。どのループも前の画素の答えを使わない形にして、コンパイラに 8〜16 画素ずつの
    // 計算（NEON・SSE）にさせる。横の合計を 1 画素ずつ足し引きする書き方（JS の形）だと 1 画素ずつにしかならない
    private func threshold(_ win: Int, _ c: Int) {
        let w = reg.w, h = reg.h, vs = self.vs
        let sw = stride >> 2
        let half = win >> 1
        let area = UInt16(win * win)
        let C = UInt16(c)
        // 1 行ぶんの作業場所（右の余りは 0 のまま）: 縦の合計・横 2/4/8 個の合計・暗いか
        let n = w + 48
        if sums.count < n * 4 { sums = [UInt16](repeating: 0, count: n * 4) }
        if dark.count < n { dark = [UInt8](repeating: 0, count: n) }
        v.withUnsafeBufferPointer { vb in
            sums.withUnsafeMutableBufferPointer { cb in
                dark.withUnsafeMutableBufferPointer { db in
                    words.withUnsafeMutableBufferPointer { wb in
                        let v = vb.baseAddress!, words = wb.baseAddress!, dark = db.baseAddress!
                        let col = cb.baseAddress!, s2 = col + n, s4 = s2 + n, s8 = s4 + n
                        words.update(repeating: 0, count: sw * h)
                        col.update(repeating: 0, count: n)
                        dark.update(repeating: 0, count: n)
                        if h < win { return }
                        for y in 0..<(win - 1) {
                            let o = v + y * vs
                            for x in 0..<w { col[x] &+= UInt16(o[x]) }
                        }
                        for y in half..<(h - half) {
                            let a = v + (y + half) * vs
                            if y > half {
                                let b = v + (y - half - 1) * vs
                                for x in 0..<w { col[x] = col[x] &+ UInt16(a[x]) &- UInt16(b[x]) }
                            } else {
                                for x in 0..<w { col[x] &+= UInt16(a[x]) }
                            }
                            rowSums(col, s2, s4, s8, w, win)
                            // s8[x] = 画素 x + half のまわりの窓の合計
                            let vo = v + y * vs + half
                            let dk = dark + half
                            for x in 0..<max(0, w - half) { dk[x] = (UInt16(vo[x]) &+ C) &* area < s8[x] ? 1 : 0 }
                            // 左の 8 画素は読まない
                            UnsafeMutableRawPointer(dark).storeBytes(of: 0, as: UInt64.self)
                            packBits(dark, words + y * sw, (w + 31) >> 5)
                        }
                    }
                }
            }
        }
    }

    // out[x] = col[x] 〜 col[x + win − 1] の合計（2 個・4 個・8 個の合計を作って組み合わせる。途中であふれても 16 ビットの引き算で戻る）
    @inline(__always)
    private func rowSums(_ col: UnsafePointer<UInt16>, _ s2: UnsafeMutablePointer<UInt16>, _ s4: UnsafeMutablePointer<UInt16>, _ out: UnsafeMutablePointer<UInt16>, _ n: Int, _ win: Int) {
        // 添字の足し算（あふれの確かめが入る）をループの中に置くと 1 画素ずつになるので、ずらした先頭を先に作る
        switch win {
        case 5:
            let c1 = col + 1, c2 = col + 2, c3 = col + 3, c4 = col + 4
            for x in 0..<n { out[x] = col[x] &+ c1[x] &+ c2[x] &+ c3[x] &+ c4[x] }
        case 11:
            let c1 = col + 1, c10 = col + 10, d2 = s2 + 2, d8 = s2 + 8, e4 = s4 + 4
            for x in 0..<(n + 10) { s2[x] = col[x] &+ c1[x] }
            for x in 0..<(n + 8) { s4[x] = s2[x] &+ d2[x] }
            for x in 0..<n { out[x] = s4[x] &+ e4[x] &+ d8[x] &+ c10[x] }
        case 15:
            let c1 = col + 1, c14 = col + 14, d2 = s2 + 2, d12 = s2 + 12, e4 = s4 + 4, e8 = s4 + 8
            for x in 0..<(n + 14) { s2[x] = col[x] &+ c1[x] }
            for x in 0..<(n + 12) { s4[x] = s2[x] &+ d2[x] }
            for x in 0..<n { out[x] = s4[x] &+ e4[x] &+ e8[x] &+ d12[x] &+ c14[x] }
        default:
            for x in 0..<n { out[x] = col[x] }
            for k in 1..<win {
                let ck = col + k
                for x in 0..<n { out[x] &+= ck[x] }
            }
        }
    }

    // 0/1 のバイト 32 個 → 1 語（下の桁が左の画素）。8 バイトずつ、掛け算 1 回で上の 8 桁に集める
    @inline(__always)
    private func packBits(_ dark: UnsafePointer<UInt8>, _ out: UnsafeMutablePointer<UInt32>, _ count: Int) {
        let p = UnsafeRawPointer(dark)
        for j in 0..<count {
            var b: UInt32 = 0
            for k in 0..<4 {
                let x = p.loadUnaligned(fromByteOffset: j * 32 + k * 8, as: UInt64.self)
                b |= UInt32(truncatingIfNeeded: (x &* 0x0102_0408_1020_4080) >> 56) &<< UInt32(k * 8)
            }
            out[j] = b
        }
    }

    private func grow(_ n: Int) {
        let cap = max(4096, n * 2)
        runX0.append(contentsOf: repeatElement(0, count: cap - runX0.count))
        runX1.append(contentsOf: repeatElement(0, count: cap - runX1.count))
        runY.append(contentsOf: repeatElement(0, count: cap - runY.count))
    }

    // 窓 1 つ分: 二値化 → ラン → 連結成分 → 四隅 → 符号
    private func pass<Img: PixelImage>(_ img: Img, _ r: Region, _ win: Int, _ found: inout [Int: [Found]], _ order: inout [Int]) {
        let w = r.w, h = r.h
        var t0 = nowMs()
        threshold(win, options.c)
        var t1 = nowMs()
        stats.msThresh += t1 - t0
        t0 = t1
        let sw = stride >> 2
        var nRuns = 0
        let lastWord = (w - 1) >> 5
        let lastMask: UInt32 = w & 31 != 0 ? (UInt32(1) << UInt32(w & 31)) &- 1 : UInt32.max
        // ビット列 → ラン。1 行のランは多くて (w + 1) / 2 個なので、行の前に場所を確かめておき、行の中では配列の確かめをしない
        for y in 0..<h {
            rowStart[y] = Int32(nRuns)
            if nRuns + w / 2 + 1 > runX0.count { grow(nRuns + w / 2 + 1) }
            nRuns = words.withUnsafeBufferPointer { wb in
                runX0.withUnsafeMutableBufferPointer { x0b in
                    runX1.withUnsafeMutableBufferPointer { x1b in
                        runY.withUnsafeMutableBufferPointer { yb in
                            let row = wb.baseAddress! + y * sw
                            let X0 = x0b.baseAddress!, X1 = x1b.baseAddress!, Y = yb.baseAddress!
                            var n = nRuns
                            var prev: UInt32 = 0
                            var start = -1
                            for j in 0...lastWord {
                                let bits = j == lastWord ? row[j] & lastMask : row[j]
                                var t = bits ^ ((bits &<< 1) | prev)
                                prev = bits >> 31
                                while t != 0 {
                                    let x = j * 32 + t.trailingZeroBitCount
                                    t &= t &- 1
                                    if start < 0 { start = x } else {
                                        X0[n] = Int32(start)
                                        X1[n] = Int32(x - 1)
                                        Y[n] = Int32(y)
                                        n += 1
                                        start = -1
                                    }
                                }
                            }
                            if start >= 0 {
                                X0[n] = Int32(start)
                                X1[n] = Int32(w - 1)
                                Y[n] = Int32(y)
                                n += 1
                            }
                            return n
                        }
                    }
                }
            }
        }
        rowStart[h] = Int32(nRuns)
        stats.runs += nRuns
        t1 = nowMs()
        stats.msRuns += t1 - t0
        t0 = t1
        defer { stats.msCand += nowMs() - t0 }
        if nRuns == 0 { return }
        if parent.count < nRuns {
            let cap = runX0.count
            parent = [Int32](repeating: 0, count: cap)
            stat = [Int32](repeating: 0, count: cap * 5)
            next = [Int32](repeating: 0, count: cap)
            tail = [Int32](repeating: 0, count: cap)
            roots = [Int32](repeating: 0, count: cap)
        }
        var nRoots = 0
        // ランを連結成分にまとめる（8 近傍）
        parent.withUnsafeMutableBufferPointer { pb in
            let parent = pb.baseAddress!
            for i in 0..<nRuns { parent[i] = Int32(i) }
            @inline(__always) func find(_ i0: Int32) -> Int32 {
                var i = i0
                while parent[Int(i)] != i {
                    parent[Int(i)] = parent[Int(parent[Int(i)])]
                    i = parent[Int(i)]
                }
                return i
            }
            runX0.withUnsafeBufferPointer { x0b in
                runX1.withUnsafeBufferPointer { x1b in
                    let X0 = x0b.baseAddress!, X1 = x1b.baseAddress!
                    for y in 1..<max(1, h) {
                        var a = Int(rowStart[y - 1])
                        let aEnd = Int(rowStart[y])
                        let bEnd = Int(rowStart[y + 1])
                        var b = aEnd
                        while b < bEnd {
                            let b0 = X0[b] - 1
                            let b1 = X1[b] + 1
                            while a < aEnd && X1[a] < b0 { a += 1 }
                            var k = a
                            while k < aEnd && X0[k] <= b1 {
                                let ra = find(Int32(k))
                                let rb = find(Int32(b))
                                if ra != rb {
                                    if rb < ra { parent[Int(ra)] = rb } else { parent[Int(rb)] = ra }
                                }
                                k += 1
                            }
                            b += 1
                        }
                    }
                    // 成分ごとの大きさと、ランのつながり
                    runY.withUnsafeBufferPointer { yb in
                        stat.withUnsafeMutableBufferPointer { sb in
                            next.withUnsafeMutableBufferPointer { nb in
                                tail.withUnsafeMutableBufferPointer { tb in
                                    roots.withUnsafeMutableBufferPointer { rootsB in
                                    let Y = yb.baseAddress!, next = nb.baseAddress!, tail = tb.baseAddress!, roots = rootsB.baseAddress!
                                    for i in 0..<nRuns {
                                        let root = Int(find(Int32(i)))
                                        let s = sb.baseAddress! + root * 5
                                        let x0 = X0[i], x1 = X1[i]
                                        next[i] = -1
                                        if root == i {
                                            s[0] = x1 - x0 + 1
                                            s[1] = x0
                                            s[2] = x1
                                            s[3] = Y[i]
                                            s[4] = Y[i]
                                            tail[root] = Int32(i)
                                            roots[nRoots] = Int32(i)
                                            nRoots += 1
                                            continue
                                        }
                                        s[0] += x1 - x0 + 1
                                        if x0 < s[1] { s[1] = x0 }
                                        if x1 > s[2] { s[2] = x1 }
                                        s[4] = Y[i]
                                        next[Int(tail[root])] = Int32(i)
                                        tail[root] = Int32(i)
                                    }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        t1 = nowMs()
        stats.msComp += t1 - t0
        t0 = t1
        // 大きさの合う成分 → 四隅 → 符号
        let edgeTop = Int32(win >> 1)
        let edgeBottom = Int32(h - 1 - (win >> 1))
        let minSide = options.minSide
        let lo = minSide * 0.6
        let hi = options.maxSide * 1.5
        stats.components += nRoots
        for j in 0..<nRoots {
            let i = Int(roots[j])
            let s = i * 5
            let bw = Double(stat[s + 2] - stat[s + 1] + 1)
            let bh = Double(stat[s + 4] - stat[s + 3] + 1)
            let big = bw > bh ? bw : bh
            let small = bw > bh ? bh : bw
            if big < minSide || big > hi || small < lo { continue }
            if stat[s + 3] <= edgeTop || stat[s + 4] >= edgeBottom || stat[s + 1] <= 8 || stat[s + 2] >= Int32(w - 1) { continue }
            let count = Double(stat[s])
            guard let quad = quadOf(i, Int(bh)) else { continue }
            let area = quadArea(quad)
            if area < minSide * minSide * 0.6 || count > area * 1.25 { continue }
            let longest = max(quad.edge(0), quad.edge(1), quad.edge(2), quad.edge(3))
            if area < longest * minSide * 0.5 { continue }
            let thin = area < longest * minSide
            let qx = quad.cx + Double(r.x)
            let qy = quad.cy + Double(r.y)
            var known = false
            var k = 0
            while k < seen.count && !known {
                let side = seen[k + 2]
                if abs(seen[k] - qx) < side * 0.15 && abs(seen[k + 1] - qy) < side * 0.15 && abs(area - side * side) < side * side * 0.3 { known = true }
                k += 3
            }
            if known { continue }
            stats.candidates += 1
            let q = Quad(x: quad.x + Double(r.x), y: quad.y + Double(r.y))
            guard let hit = decode(img, q) else {
                if options.unread && !thin && looksLikeMarker(img, q) {
                    unreadRaw.append(UnreadQuad(corners: q.list.map { JSMath.round($0 * 10) / 10 }, side: q.side))
                }
                continue
            }
            var ordered = q.turned(hit.rot)
            var m = look(img, hit.id, ordered)
            if options.refine, let fine = refine(ordered, Double(m.max)) {
                let mf = look(img, hit.id, fine)
                if mf.fit >= m.fit - options.refineTol && (mf.fit >= options.minFit || m.fit < options.minFit) {
                    m = mf
                    ordered = fine
                }
            }
            if m.fit < options.minFit { continue }
            let f = Found(marker(hit.id, m))
            if thin || (hit.bad > 0 && m.fit < options.weakFit) { f.weak = true; weakList.append(f) } else if m.fit >= SURE_FIT && seen.count + 3 <= 3 * 512 {
                seen.append(ordered.cx)
                seen.append(ordered.cy)
                seen.append(area.squareRoot())
            }
            stats.decoded += 1
            let cx = ordered.cx, cy = ordered.cy
            if found[hit.id] == nil { found[hit.id] = []; order.append(hit.id) }
            var list = found[hit.id]!
            var dup = -1
            for k in 0..<list.count where dup < 0 {
                let o = list[k].m
                let ox = (o.corners[0] + o.corners[2] + o.corners[4] + o.corners[6]) / 4
                let oy = (o.corners[1] + o.corners[3] + o.corners[5] + o.corners[7]) / 4
                if hypot(ox - cx, oy - cy) < max(f.m.side, o.side) * 0.5 { dup = k }
            }
            if dup < 0 { list.append(f) } else if list[dup].m.fit < m.fit {
                weakList.removeAll { $0 === list[dup] }
                list[dup] = f
            } else { weakList.removeAll { $0 === f } }
            found[hit.id] = list
        }
    }

    // 成分の四隅: 行ごとの左端・右端の点の凸包から、失う面積のいちばん小さい頂点を除いて 4 つにする。画像の座標で時計回り
    private func quadOf(_ root: Int, _ rows: Int) -> Quad? {
        if hx.count < rows * 2 + 4 {
            hx = [Double](repeating: 0, count: rows * 4 + 16)
            hy = [Double](repeating: 0, count: rows * 4 + 16)
        }
        if lx.count < rows + 1 {
            lx = [Int32](repeating: 0, count: rows * 2 + 8)
            rx = [Int32](repeating: 0, count: rows * 2 + 8)
            ys = [Int32](repeating: 0, count: rows * 2 + 8)
        }
        let n = rowEnds(root)
        if n < 3 { return nil }
        let m = hull(n)
        if m < 4 { return nil }
        if idx.count < m {
            idx = [Int](repeating: 0, count: m * 2)
            hullA = [Double](repeating: 0, count: m * 2)
        }
        var q = Quad()
        hx.withUnsafeBufferPointer { hx in
            hy.withUnsafeBufferPointer { hy in
                idx.withUnsafeMutableBufferPointer { idx in
                    hullA.withUnsafeMutableBufferPointer { ar in
                        for k in 0..<m { idx[k] = k }
                        // 除くと失う面積。1 つ除いたら、変わるのは両隣だけ
                        var L = m
                        @inline(__always) func lost(_ k: Int) -> Double {
                            let a = idx[k == 0 ? L - 1 : k - 1], b = idx[k], c = idx[k == L - 1 ? 0 : k + 1]
                            return abs((hx[b] - hx[a]) * (hy[c] - hy[a]) - (hy[b] - hy[a]) * (hx[c] - hx[a]))
                        }
                        for k in 0..<L { ar[k] = lost(k) }
                        while L > 4 {
                            var best = 0
                            for k in 1..<L where ar[k] < ar[best] { best = k }
                            L -= 1
                            for k in best..<L {
                                idx[k] = idx[k + 1]
                                ar[k] = ar[k + 1]
                            }
                            let after = best == L ? 0 : best
                            let before = after == 0 ? L - 1 : after - 1
                            ar[after] = lost(after)
                            ar[before] = lost(before)
                        }
                        for k in 0..<4 {
                            q.x[k] = hx[idx[k]]
                            q.y[k] = hy[idx[k]]
                        }
                    }
                }
            }
        }
        if quadArea(q) < 0 {
            (q.x[1], q.x[3]) = (q.x[3], q.x[1])
            (q.y[1], q.y[3]) = (q.y[3], q.y[1])
        }
        return q
    }

    // 成分の行ごとの左端・右端（ys・lx・rx）。行の数を返す
    private func rowEnds(_ root: Int) -> Int {
        runX0.withUnsafeBufferPointer { x0b in
            runX1.withUnsafeBufferPointer { x1b in
                runY.withUnsafeBufferPointer { yb in
                    next.withUnsafeBufferPointer { nb in
                        lx.withUnsafeMutableBufferPointer { lb in
                            rx.withUnsafeMutableBufferPointer { rb in
                                ys.withUnsafeMutableBufferPointer { ysb in
                                    let X0 = x0b.baseAddress!, X1 = x1b.baseAddress!, Y = yb.baseAddress!, next = nb.baseAddress!
                                    let l = lb.baseAddress!, r = rb.baseAddress!, ys = ysb.baseAddress!
                                    var y: Int32 = -1
                                    var n = 0
                                    var i = root
                                    while i >= 0 {
                                        if Y[i] != y {
                                            y = Y[i]
                                            ys[n] = y
                                            l[n] = X0[i]
                                            r[n] = X1[i]
                                            n += 1
                                        } else {
                                            if X0[i] < l[n - 1] { l[n - 1] = X0[i] }
                                            if X1[i] > r[n - 1] { r[n - 1] = X1[i] }
                                        }
                                        i = Int(next[i])
                                    }
                                    return n
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 行ごとの両端の点の凸包（hx・hy）。頂点の数を返す
    private func hull(_ n: Int) -> Int {
        lx.withUnsafeBufferPointer { l in
            rx.withUnsafeBufferPointer { r in
                ys.withUnsafeBufferPointer { ys in
                    hx.withUnsafeMutableBufferPointer { hxb in
                        hy.withUnsafeMutableBufferPointer { hyb in
                            let hx = hxb.baseAddress!, hy = hyb.baseAddress!
                            var m = 0
                            @inline(__always) func push(_ px: Double, _ py: Double, _ base: Int) {
                                while m - base >= 2 && (hx[m - 1] - hx[m - 2]) * (py - hy[m - 2]) - (hy[m - 1] - hy[m - 2]) * (px - hx[m - 2]) >= 0 { m -= 1 }
                                hx[m] = px
                                hy[m] = py
                                m += 1
                            }
                            for k in 0..<n { push(Double(l[k]), Double(ys[k]), 0) }
                            let base = m - 1
                            for k in Swift.stride(from: n - 1, through: 0, by: -1) { push(Double(r[k]), Double(ys[k]), base) }
                            if m > 1 && hx[m - 1] == hx[0] && hy[m - 1] == hy[0] { m -= 1 }
                            return m
                        }
                    }
                }
            }
        }
    }

    // マーカーの辺を 1 とした位置 grid の 15×15 点が、画像のどの画素か（points に x・y の順。画像の外は x = -1）
    @inline(__always)
    private func project(_ H: Homography, _ W: Int, _ Hh: Int) {
        let grid = self.grid, pts = points, top = work, left = work + 15, low = work + 30
        for i in 0..<15 {
            top[i] = H.a * grid[i]
            left[i] = H.d * grid[i]
            low[i] = H.g * grid[i]
        }
        let w = Double(W), h = Double(Hh)
        for j in 0..<15 {
            let v = grid[j]
            let b = H.b * v, e = H.e * v, k = H.h * v
            let row = pts + j * 30
            for i in 0..<15 {
                // 0 以上なので、切り捨てで JS の Math.round と同じ
                let den = low[i] + k + 1
                let x = (top[i] + b + H.c) / den + 0.5
                let y = (left[i] + e + H.f) / den + 0.5
                let inside = x >= 0 && y >= 0 && x < w && y < h
                row[2 * i] = inside ? Int32(x) : -1
                row[2 * i + 1] = inside ? Int32(y) : 0
            }
        }
    }

    // 5×5 のマスの中心付近を読み、枠が黒く、中の 3×3 が辞書のどれかに一致すれば ID と回転
    private func decode<Img: PixelImage>(_ img: Img, _ q: Quad) -> (id: Int, rot: Int, bad: Int)? {
        guard let H = squareToQuad(q) else { return nil }
        let W = img.width, Hh = img.height
        let val = work + 60
        var lo = 255.0, hi = 0.0
        for k in 0..<25 {
            let u = grid[(k % 5) * 3 + 1], vv = grid[(k / 5) * 3 + 1]
            let den = H.g * u + H.h * vv + 1
            let xi = Int(jsRound((H.a * u + H.b * vv + H.c) / den)), yi = Int(jsRound((H.d * u + H.e * vv + H.f) / den))
            if xi < 0 || yi < 0 || xi >= W || yi >= Hh { return nil }
            let p = img.rgb(xi, yi)
            let m = Double(max(p.r, max(p.g, p.b)))
            val[k] = m
            if m < lo { lo = m }
            if m > hi { hi = m }
        }
        if hi - lo < 24 { return nil }
        do {
            let thr0 = (lo + hi) / 2
            var bright = 0
            for k in 0..<25 {
                let rr = k / 5, cc = k % 5
                if (rr == 0 || cc == 0 || rr == 4 || cc == 4) && val[k] > thr0 { bright += 1 }
            }
            if bright > options.borderErrors + 2 { return nil }
        }
        project(H, W, Hh)
        lo = 255
        hi = 0
        for r in 0..<5 {
            for c in 0..<5 {
                var sum = 0
                var cnt = 0
                for iy in 0..<3 {
                    let row = points + (r * 3 + iy) * 30 + c * 6
                    for ix in 0..<3 {
                        let xi = Int(row[2 * ix])
                        if xi < 0 { continue }
                        let p = img.rgb(xi, Int(row[2 * ix + 1]))
                        sum += max(p.r, max(p.g, p.b))
                        cnt += 1
                    }
                }
                if cnt == 0 { return nil }
                let m = Double(sum) / Double(cnt)
                val[r * 5 + c] = Double(Float(m)) // JS は Float32Array に置いてから比べる
                if m < lo { lo = m }
                if m > hi { hi = m }
            }
        }
        if hi - lo < 30 { return nil }
        let thr = (lo + hi) / 2
        var bad = 0
        for r in 0..<5 {
            for c in 0..<5 where (r == 0 || c == 0 || r == 4 || c == 4) && val[r * 5 + c] > thr {
                bad += 1
                if bad > options.borderErrors { return nil }
            }
        }
        var code = 0
        for r in 0..<3 { for c in 0..<3 where val[(r + 1) * 5 + c + 1] > thr { code |= 1 << (r * 3 + c) } }
        let hit = table[code]
        return hit >= 0 ? (Int(hit) / 4, Int(hit) % 4, bad) : nil
    }

    // 四隅を明暗の境目に合わせ直す（src/aruco/quadDetect.ts の refine と同じ）
    private func refine(_ c: Quad, _ contrast: Double) -> Quad? {
        let w = reg.w, h = reg.h, vs = self.vs
        let gmin = max(10, contrast * 0.2)
        var cur = c
        let cx0 = c.cx, cy0 = c.cy
        // 辺ごとの直線（通る点・向き）と、辺の上の点
        let L = work, fx = work + 16, fy = work + 32, fw = work + 48
        for pass in 0..<2 {
            var fitted = 0
            for k in 0..<4 {
                let ax = cur.x[k], ay = cur.y[k]
                let bx = cur.x[(k + 1) & 3], by = cur.y[(k + 1) & 3]
                let len = hypot(bx - ax, by - ay)
                let dx = (bx - ax) / (len == 0 ? 1 : len)
                let dy = (by - ay) / (len == 0 ? 1 : len)
                L[k * 4] = ax
                L[k * 4 + 1] = ay
                L[k * 4 + 2] = dx
                L[k * 4 + 3] = dy
                if len < 6 { continue }
                var nx = dy, ny = -dx
                if nx * ((ax + bx) / 2 - cx0) + ny * ((ay + by) / 2 - cy0) < 0 {
                    nx = -nx
                    ny = -ny
                }
                let ox = (cur.x[(k + 2) & 3] + cur.x[(k + 3) & 3]) / 2
                let oy = (cur.y[(k + 2) & 3] + cur.y[(k + 3) & 3]) / 2
                let cell = abs(nx * (ox - ax) + ny * (oy - ay)) / 5
                let R = pass == 0 ? max(1, min(3, Int(jsRound(cell * 0.6)))) : 1
                let K = len >= 20 ? 10 : (len >= 12 ? 6 : 4)
                var n = 0
                var sw = 0.0, mx = 0.0, my = 0.0
                for i in 0..<K {
                    let sP = 0.15 + (0.7 * (Double(i) + 0.5)) / Double(K)
                    let px = ax + (bx - ax) * sP - Double(reg.x)
                    let py = ay + (by - ay) * sP - Double(reg.y)
                    var prev = -1.0, best = 0.0, gPrev = 0.0, gBest0 = 0.0, gBest1 = 0.0
                    var bt = 0.0
                    var last = 0
                    var ok = true
                    for j in 0...(2 * R + 1) {
                        let t = Double(j - R) - 0.5
                        let x = px + nx * t, y = py + ny * t
                        let x0 = Int(x.rounded(.down)), y0 = Int(y.rounded(.down))
                        if x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h {
                            ok = false
                            break
                        }
                        let u = x - Double(x0), q = y - Double(y0)
                        let o = y0 * vs + x0
                        let f = (Double(v[o]) * (1 - u) + Double(v[o + 1]) * u) * (1 - q) + (Double(v[o + vs]) * (1 - u) + Double(v[o + vs + 1]) * u) * q
                        if j > 0 {
                            let g = f - prev
                            if last == 1 {
                                gBest1 = g
                                last = 0
                            }
                            if g > best {
                                best = g
                                bt = Double(j - R - 1)
                                gBest0 = gPrev
                                gBest1 = 0
                                last = 1
                            }
                            gPrev = g
                        }
                        prev = f
                    }
                    if !ok || best < gmin { continue }
                    let den = gBest0 - 2 * best + gBest1
                    if bt > Double(-R) && bt < Double(R) && den < 0 { bt += max(-0.5, min(0.5, (0.5 * (gBest0 - gBest1)) / den)) }
                    let qx = px + nx * bt + Double(reg.x)
                    let qy = py + ny * bt + Double(reg.y)
                    fx[n] = qx
                    fy[n] = qy
                    fw[n] = best
                    n += 1
                    sw += best
                    mx += qx * best
                    my += qy * best
                }
                if n < 3 || n * 2 < K { continue }
                if sw / Double(n) < contrast * SHARP { return nil }
                var ux = dx, uy = dy
                for round in 0..<2 {
                    if round > 0 {
                        var m2 = 0
                        var s2 = 0.0, ax2 = 0.0, ay2 = 0.0
                        for i in 0..<n {
                            let res = abs((fx[i] - mx) * uy - (fy[i] - my) * ux)
                            if res > 0.75 { fw[i] = 0 } else {
                                m2 += 1
                                s2 += fw[i]
                                ax2 += fx[i] * fw[i]
                                ay2 += fy[i] * fw[i]
                            }
                        }
                        if m2 == n { break }
                        if m2 < 3 || m2 * 2 < K {
                            n = 0
                            break
                        }
                        sw = s2
                        mx = ax2
                        my = ay2
                    }
                    mx /= sw
                    my /= sw
                    var sxx = 0.0, sxy = 0.0, syy = 0.0
                    for i in 0..<n {
                        let ex = fx[i] - mx, ey = fy[i] - my
                        sxx += fw[i] * ex * ex
                        sxy += fw[i] * ex * ey
                        syy += fw[i] * ey * ey
                    }
                    let th = 0.5 * atan2(2 * sxy, sxx - syy)
                    ux = cos(th)
                    uy = sin(th)
                    if ux * dx + uy * dy < 0 {
                        ux = -ux
                        uy = -uy
                    }
                }
                if n == 0 { continue }
                if ux * dx + uy * dy < 0.94 { continue }
                L[k * 4] = mx
                L[k * 4 + 1] = my
                L[k * 4 + 2] = ux
                L[k * 4 + 3] = uy
                fitted += 1
            }
            if fitted == 0 { return pass > 0 ? cur : nil }
            var out = Quad()
            for k in 0..<4 {
                let a = ((k + 3) & 3) * 4, b = k * 4
                let det = L[a + 2] * L[b + 3] - L[a + 3] * L[b + 2]
                if abs(det) < 0.05 { return pass > 0 ? cur : nil }
                let t = ((L[b] - L[a]) * L[b + 3] - (L[b + 1] - L[a + 1]) * L[b + 2]) / det
                let x = L[a] + L[a + 2] * t, y = L[a + 1] + L[a + 3] * t
                if hypot(x - c.x[k], y - c.y[k]) > 9 { return pass > 0 ? cur : nil }
                out.x[k] = x
                out.y[k] = y
            }
            cur = out
        }
        return cur
    }

    private func marker(_ id: Int, _ l: Look) -> Marker {
        let q = l.q
        let angle = atan2(q.y[1] - q.y[0], q.x[1] - q.x[0]) * 180 / Double.pi
        return Marker(id: id, corners: q.list, side: q.side, angle: angle, rgb: [l.rgb.r, l.rgb.g, l.rgb.b], contrastGray: l.gray, contrastMax: l.max, fit: l.fit)
    }

    // マスの中心付近（3×3 点）を読み、明るいマスの色・明るいマス − 黒いマスの差・明暗が符号どおりの割合
    private func look<Img: PixelImage>(_ img: Img, _ id: Int, _ c0: Quad) -> Look {
        var out = Look(q: c0)
        for k in 0..<4 {
            out.q.x[k] = jsRound(c0.x[k] * 10) / 10
            out.q.y[k] = jsRound(c0.y[k] * 10) / 10
        }
        guard let H = squareToQuad(out.q) else { return out }
        project(H, img.width, img.height)
        let points = self.points, sv = pointMax, sl = pointLight
        var lr = 0, lg = 0, lb = 0, lmax = 0, nl = 0, dmax = 0, nd = 0
        var lgray = 0.0, dgray = 0.0
        var n = 0
        bits[id].withUnsafeBufferPointer { bits in
            for r in 0..<5 {
                for c in 0..<5 {
                    let light = bits[r * 5 + c] > 0
                    for iy in 0..<3 {
                        let row = points + (r * 3 + iy) * 30 + c * 6
                        for ix in 0..<3 {
                            let xi = Int(row[2 * ix])
                            if xi < 0 { continue }
                            let p = img.rgb(xi, Int(row[2 * ix + 1]))
                            let mx = max(p.r, max(p.g, p.b))
                            let gray = 0.299 * Double(p.r) + 0.587 * Double(p.g) + 0.114 * Double(p.b)
                            sv[n] = Int32(mx)
                            sl[n] = light
                            n += 1
                            if light {
                                lr += p.r; lg += p.g; lb += p.b; lgray += gray; lmax += mx; nl += 1
                            } else {
                                dgray += gray; dmax += mx; nd += 1
                            }
                        }
                    }
                }
            }
        }
        let L = Double(max(1, nl)), D = Double(max(1, nd))
        let light = Double(lmax) / L, dark = Double(dmax) / D
        let mid = (light + dark) / 2
        var ok = 0
        for k in 0..<n where (Double(sv[k]) > mid) == sl[k] { ok += 1 }
        out.rgb = (Int(jsRound(Double(lr) / L)), Int(jsRound(Double(lg) / L)), Int(jsRound(Double(lb) / L)))
        if nl > 0 && nd > 0 {
            out.gray = Int(jsRound(lgray / L - dgray / D))
            out.max = Int(jsRound(light - dark))
        }
        out.fit = n > 0 ? Double(ok) / Double(n) : 0
        return out
    }
}

private func quadArea(_ q: Quad) -> Double {
    var a = 0.0
    for i in 0..<4 {
        let n = (i + 1) & 3
        a += q.x[i] * q.y[n] - q.x[n] * q.y[i]
    }
    return a / 2
}

// 単位正方形 → 四角 q の射影変換（Heckbert の式）
private func squareToQuad(_ q: Quad) -> Homography? {
    let (x0, y0) = (q.x[0], q.y[0]), (x1, y1) = (q.x[1], q.y[1]), (x2, y2) = (q.x[2], q.y[2]), (x3, y3) = (q.x[3], q.y[3])
    let dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3
    let dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3
    let den = dx1 * dy2 - dx2 * dy1
    if abs(den) < 1e-9 { return nil }
    let g = (sx * dy2 - dx2 * sy) / den
    let h = (dx1 * sy - sx * dy1) / den
    return Homography(a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0, d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0, g: g, h: h)
}
