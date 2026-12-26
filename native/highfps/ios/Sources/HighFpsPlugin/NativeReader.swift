// 全部 Swift の 240fps で読む（佑樹さんの方針 2026-12-19。docs/native.md の「Swift で読む」）: カメラの全フレームを Swift でマーカー検出し
// （いくつかの queue で並べて）、撮った順にキューブ当てはめ（native/detect の LatticeTracker。JS と 1 ビットまで同じ答え）に通す。
// JS は cvframe://localhost/reads?after=通し番号 で受け取り、精密解析に渡す（src/native/nativeReads.ts → Refiner.fromNative）。
// - マーカーの座標は JS の映像と同じ向き（いつも縦持ち: バッファを時計回りに 90°。横持ちのときは JS が受け取ってから回す: nativeReads.ts の turnLat）
// - 時刻は撮影時刻（ホストの時計の ms）。JS がアプリの時間軸に合わせる
// - 焦点距離は形式の画角から（videoFieldOfView）。読み切れない（検出の途中のフレームが多すぎる）フレームは読まずに数える（dropped）
// 1 フレームの書き方は tests/debug/nativeLattice.debug.test.ts の .lat と同じ（t, f, cx, cy, マーカーの数, 0, マーカー…, 答え 81 個。Float64）
import CoreVideo
import CubeDetect
import Foundation

final class NativeReader {
    private let workers: [(queue: DispatchQueue, det: LiveDetector)]
    private let fitQueue = DispatchQueue(label: "cubevision.reader.fit", qos: .userInteractive)
    private let lock = NSLock()
    private let maxInflight: Int
    private let focal: Double
    // lock の中
    private var inflight = 0
    private var nextSeq = 0
    private var offered = 0
    private var resting = false
    private var readOnly = false
    private var dropped = 0
    private var reads: [(seq: Int, data: [Double])] = []
    private var lastOffered = 0.0
    private var spent = (frames: 0, detect: 0.0, fit: 0.0) // 読んだ枚数と、かかった時間の合計（ms）
    // fitQueue の中
    private var pending: [Int: (t: Double, markers: [LatticeMarker], quads: [LatticeQuad], w: Int, h: Int, ms: Double, buf: CVPixelBuffer?)] = [:]
    private var fitSeq = 0
    private var tracker: LatticeTracker?
    // 枠なしの模様を読む（自分の当てはめを持ち、それをそのまま読みの当てはめに使う）
    private let bare: PatternReader?
    private let learner: PatternLearner? // 枠なしのシールの「貼った位置を覚える」間だけ
    private let noFrames: Bool // 枠ありのシールが 1 枚もない（検出をしない）
    private var follower: PatternFollower?
    // ID の読めない四角も渡す 2 つ目の当てはめ（quads のとき）。答えは見えた通りの 3D だけに使う（JS の RefineInput.latticeQuads）
    private var motionTracker: LatticeTracker?
    // 層の回しの読み。答えは精密解析の手の時刻に使う（JS の Refiner.addPair）
    private var pair: LayerPair?
    private let quads: Bool
    private var detectMs: [Double] = []
    private var fitMs: [Double] = []
    private var markerSum = 0
    private var tracked = 0
    private var maxLagMs = 0.0
    private var first = -1.0
    private var last = 0.0

    /// focal: 縦にした映像の焦点距離（画素）。threads: 検出を並べる数。quads: ID の読めない四角も当てはめに渡す（ID なしの追従の案1）。
    /// markerScale: 小さいシールのマーカーを今のシールの大きさに直す倍率（LiveDetector.markerScale）
    /// blueBody: 青い面に外のふちがないシールも読む（LiveDetector.blueBody）
    /// bare: 枠なしの模様だけのシール（"but-centers" = センターだけ枠あり、"all" = 全部、"all54" = 全部で 54 枚とも違う形。PatternRead.swift。模様の一辺は枠ありの枠の外側と同じ）
    /// placement: シールの貼った位置（LiveDetector.placement）
    /// learn: 枠なしのシールの貼った位置を覚える間（揃えたキューブを、角度を限らずに読む。PatternLearn.swift）。当てはめはしない
    init(focal: Double, threads: Int, maxInflight: Int, quads: Bool = false, markerScale: Double = 1, blueBody: Bool = false, bare: String? = nil, placement: [Double]? = nil, learn: Bool = false) {
        self.focal = focal
        self.maxInflight = max(1, maxInflight)
        self.quads = quads
        noFrames = bare == "all" || bare == "all54"
        if let bare {
            var o = PatternOptions()
            o.cell = MARKER_SIDE / markerScale / 3
            let codes = bare == "all54" ? ALL54_CODES : BARE54_CODES
            self.bare = PatternReader(centers: noFrames, codes: codes, options: o, placement: placement)
            learner = learn ? PatternLearner(centers: noFrames, codes: codes, cell: o.cell) : nil
        } else {
            self.bare = nil
            learner = nil
        }
        var opt = QuadOptions()
        opt.unread = quads
        workers = (0..<max(1, threads)).map { k -> (queue: DispatchQueue, det: LiveDetector) in
            let det = LiveDetector(options: opt, shrinkSide: .infinity)
            det.markerScale = markerScale
            det.blueBody = blueBody
            det.placement = placement
            return (DispatchQueue(label: "cubevision.reader.detect\(k)", qos: .userInteractive), det)
        }
    }

    /// 休む間は、届いたフレームを読まない（抜けにも数えない）
    func rest(_ on: Bool) {
        lock.lock()
        resting = on
        lock.unlock()
    }

    /// 四角ありの当てはめと層の回しの読み（精密解析だけが使う）を休む。また始めるときは新しい当てはめから
    func skipMotion(_ on: Bool) {
        lock.lock()
        readOnly = on
        lock.unlock()
    }

    /// 始めてからここまでに読んだ枚数と、検出・当てはめにかかった時間の合計（ms）
    func work() -> (frames: Int, detect: Double, fit: Double) {
        lock.lock()
        defer { lock.unlock() }
        return spent
    }

    /// カメラの queue から呼ぶ（t: 撮影時刻の秒）
    func offer(_ buf: CVPixelBuffer, _ t: Double) {
        lock.lock()
        if resting {
            lock.unlock()
            return
        }
        offered += 1
        lastOffered = t
        if inflight >= maxInflight {
            dropped += 1
            lock.unlock()
            return
        }
        inflight += 1
        let seq = nextSeq
        nextSeq += 1
        lock.unlock()
        let w = workers[seq % workers.count]
        w.queue.async {
            let t0 = DispatchTime.now().uptimeNanoseconds
            var markers: [LatticeMarker] = []
            var quads: [LatticeQuad] = []
            var size = (w: 0, h: 0)
            NativeReader.withImage(buf) { img in
                let bw = img.width, bh = img.height
                // 縦にする: (x, y) → (bh − 1 − y, x)（画素の真ん中が整数の座標。四隅の順は回しても変わらない）
                size = (bh, bw)
                if self.noFrames { return }
                markers = w.det.detect(img).map { m in
                    var c = [Double](repeating: 0, count: 8)
                    for k in 0..<4 {
                        c[2 * k] = Double(bh - 1) - m.corners[2 * k + 1]
                        c[2 * k + 1] = m.corners[2 * k]
                    }
                    return LatticeMarker(id: m.id, corners: c, side: m.side)
                }
                quads = w.det.unread.map { q in
                    var c = [Double](repeating: 0, count: 8)
                    for k in 0..<4 {
                        c[2 * k] = Double(bh - 1) - q.corners[2 * k + 1]
                        c[2 * k + 1] = q.corners[2 * k]
                    }
                    return LatticeQuad(corners: c, side: q.side)
                }
            }
            let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
            // 枠なしの模様は当てはめの続きで読むので、それまで画像を持っておく（読み終えるまで inflight に数える）
            let keep = self.bare == nil || size.w == 0 ? nil : buf
            if keep == nil { self.done() }
            self.fitQueue.async {
                self.pending[seq] = (t * 1000, markers, quads, size.w, size.h, ms, keep)
                self.drain()
            }
        }
    }

    private func done() {
        lock.lock()
        inflight -= 1
        lock.unlock()
    }

    private static func withImage(_ buf: CVPixelBuffer, _ body: (YUVImage) -> Void) {
        CVPixelBufferLockBaseAddress(buf, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
        guard CVPixelBufferGetPlaneCount(buf) >= 2, let y = CVPixelBufferGetBaseAddressOfPlane(buf, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(buf, 1) else { return }
        body(YUVImage(
            y: y.assumingMemoryBound(to: UInt8.self), yRow: CVPixelBufferGetBytesPerRowOfPlane(buf, 0),
            uv: uv.assumingMemoryBound(to: UInt8.self), uvRow: CVPixelBufferGetBytesPerRowOfPlane(buf, 1),
            width: CVPixelBufferGetWidthOfPlane(buf, 0), height: CVPixelBufferGetHeightOfPlane(buf, 0)))
    }

    // fitQueue の中: 撮った順に当てはめる
    private func drain() {
        while var p = pending.removeValue(forKey: fitSeq) {
            fitSeq += 1
            guard p.w > 0 else { continue }
            let t0 = DispatchTime.now().uptimeNanoseconds
            if tracker == nil { tracker = LatticeTracker(cam: LatticeCamera(f: focal, cx: Double(p.w) / 2, cy: Double(p.h) / 2)) }
            var tr = tracker!
            // 読みの当てはめには四角を渡さない（手順が少し悪くなる）。四角ありの当てはめは 2 つ目で回し、f = −1 のフレームとして続ける（latticeWire.ts）
            let out: LatticeOut
            if let learner, let buf = p.buf {
                NativeReader.withImage(buf) { p.markers = learner.step(p.t, $0, tr.cam, p.markers, rotated: true) }
                p.buf = nil
                done()
                out = learner.out
            } else if let bare, let buf = p.buf {
                if follower == nil { follower = PatternFollower(cam: tr.cam, reader: bare) }
                let f = follower!
                NativeReader.withImage(buf) { p.markers = f.step(p.t, $0, p.markers, rotated: true) }
                p.buf = nil
                done()
                tr = f.tracker
                out = f.out
            } else { out = tr.step(p.t, p.markers, []) }
            var v: [Double] = [p.t, tr.cam.f, tr.cam.cx, tr.cam.cy, Double(p.markers.count), 0]
            v.reserveCapacity(6 + p.markers.count * 10 + 81 + (quads ? 87 : 0))
            for m in p.markers {
                v.append(Double(m.id))
                v.append(m.side)
                v.append(contentsOf: m.corners)
            }
            v.append(contentsOf: encodeOut(out))
            lock.lock()
            let skip = readOnly
            lock.unlock()
            if skip {
                motionTracker = nil
                pair = nil
            } else {
                if pair == nil { pair = LayerPair(cam: tr.cam) }
                pair!.push(p.t, p.markers)
                pair!.next()?.write(&v)
            }
            if quads, !skip {
                if motionTracker == nil {
                    // 3D 用の当てはめには holdBody を入れない（四角ありでは 3D の層の一致が下がった。JS の Refiner.simNative と同じ）
                    var mo = LatticeOptions()
                    mo.holdBody = 0
                    motionTracker = LatticeTracker(cam: tr.cam, options: mo)
                }
                let mo = motionTracker!.step(p.t, p.markers, p.quads)
                v.append(contentsOf: [p.t, -1, tr.cam.cx, tr.cam.cy, 0, 0])
                v.append(contentsOf: encodeOut(mo))
            }
            let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
            fitMs.append(ms)
            detectMs.append(p.ms)
            markerSum += p.markers.count
            if out.status == .track { tracked += 1 }
            if first < 0 { first = p.t }
            last = p.t
            lock.lock()
            reads.append((fitSeq - 1, v))
            spent = (spent.frames + 1, spent.detect + p.ms, spent.fit + ms)
            maxLagMs = max(maxLagMs, lastOffered * 1000 - p.t)
            lock.unlock()
        }
    }

    /// seq より後に読んだフレーム（つないだ Float64 のバイト列）と、その最後の通し番号。古い分（JS が受け取って 10 秒より前）は捨てる
    func reads(after seq: Int) -> (data: Data, last: Int)? {
        lock.lock()
        defer { lock.unlock() }
        if let k = reads.firstIndex(where: { $0.seq > seq - 2400 }), k > 0 { reads.removeFirst(k) }
        guard let start = reads.firstIndex(where: { $0.seq > seq }) else { return nil }
        var d = Data()
        for r in reads[start...] { r.data.withUnsafeBufferPointer { d.append(UnsafeBufferPointer(start: UnsafeRawPointer($0.baseAddress!).assumingMemoryBound(to: UInt8.self), count: $0.count * 8)) } }
        return (d, reads[reads.count - 1].seq)
    }

    /// 読みかけを全部読み終えてから、様子を返す
    func finish(_ done: @escaping ([String: Any]) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            for w in self.workers { w.queue.sync {} }
            self.fitQueue.sync {}
            self.fitQueue.async {
                let r1 = { (x: Double) -> Double in (x * 100).rounded() / 100 }
                let stat = { (a: [Double]) -> [String: Double] in
                    let s = a.sorted()
                    let n = s.count
                    return n == 0 ? [:] : ["mean": r1(s.reduce(0, +) / Double(n)), "p50": r1(s[n / 2]), "p90": r1(s[min(n - 1, n * 9 / 10)]), "max": r1(s[n - 1])]
                }
                self.lock.lock()
                let offered = self.offered, dropped = self.dropped, lag = self.maxLagMs
                self.lock.unlock()
                let n = self.fitMs.count
                let secs = (self.last - self.first) / 1000
                done([
                    "offered": offered, "dropped": dropped, "read": n, "tracked": self.tracked,
                    "readFps": secs > 0 ? r1(Double(n - 1) / secs) : 0,
                    "detectMs": stat(self.detectMs), "fitMs": stat(self.fitMs),
                    "markers": n == 0 ? 0 : r1(Double(self.markerSum) / Double(n)),
                    "maxLagMs": r1(lag), "focal": r1(self.focal), "threads": self.workers.count,
                    "lastSeq": self.fitSeq - 1,
                ])
            }
        }
    }
}
