// JS（src/aruco/bareRead.ts）から呼ぶ入口。1 つの WebAssembly の実体が 1 本の映像を読む（撮った順に 1 コマずつ）。
// 画像は RGBA で受け取り、Swift の読みが使う YUV（BT.709・全範囲。YUVImage）に直してから読む。答えの書き方は iPhone アプリの Swift の読みと
// 同じ（native/highfps の NativeReader.swift の 1 フレーム分・src/track/shape/latticeWire.ts）
import CubeDetect

private final class Reader {
    let w: Int, h: Int
    let rgba: UnsafeMutablePointer<UInt8>
    let y: UnsafeMutablePointer<UInt8>, uv: UnsafeMutablePointer<UInt8>
    let detector: LiveDetector? // 枠ありのシールが混じるときだけ
    let follower: PatternFollower
    let learner: PatternLearner?
    var pair: LayerPair
    var out: [Double] = []

    init(_ w: Int, _ h: Int, focal: Double, centers: Bool, codes: [Int], markerScale: Double, shutter: Double, placement: [Double]?, learn: Bool) {
        self.w = w
        self.h = h
        rgba = .allocate(capacity: w * h * 4)
        y = .allocate(capacity: w * h)
        uv = .allocate(capacity: w * h / 2)
        var o = PatternOptions()
        o.cell = MARKER_SIDE / markerScale / 3
        o.shutter = shutter
        let cam = LatticeCamera(f: focal, cx: Double(w) / 2, cy: Double(h) / 2)
        follower = PatternFollower(cam: cam, reader: PatternReader(centers: centers, codes: codes, options: o, placement: placement))
        learner = learn ? PatternLearner(centers: centers, codes: codes, cell: o.cell) : nil
        pair = LayerPair(cam: cam)
        if centers { detector = nil } else {
            let d = LiveDetector(shrinkSide: .infinity)
            d.markerScale = markerScale
            d.blueBody = true
            d.placement = placement
            detector = d
        }
    }

    deinit {
        rgba.deallocate()
        y.deallocate()
        uv.deallocate()
    }

    /// RGBA → YUV（幅・高さは偶数）
    private func toYUV() {
        for r in stride(from: 0, to: h, by: 2) {
            let a = rgba + r * w * 4, b = a + w * 4
            let ya = y + r * w, yb = ya + w, c = uv + r / 2 * w
            for x in 0..<w {
                let i = x * 4
                ya[x] = UInt8(truncatingIfNeeded: (Int32(a[i]) &* 13933 &+ Int32(a[i + 1]) &* 46871 &+ Int32(a[i + 2]) &* 4732 &+ 32768) &>> 16)
                yb[x] = UInt8(truncatingIfNeeded: (Int32(b[i]) &* 13933 &+ Int32(b[i + 1]) &* 46871 &+ Int32(b[i + 2]) &* 4732 &+ 32768) &>> 16)
            }
            for x in 0..<(w / 2) {
                let i = x * 8
                let R = Int32(a[i]) &+ Int32(a[i + 4]) &+ Int32(b[i]) &+ Int32(b[i + 4])
                let G = Int32(a[i + 1]) &+ Int32(a[i + 5]) &+ Int32(b[i + 1]) &+ Int32(b[i + 5])
                let B = Int32(a[i + 2]) &+ Int32(a[i + 6]) &+ Int32(b[i + 2]) &+ Int32(b[i + 6])
                // 4 画素の合計 → (B − Y) / 1.8556・(R − Y) / 1.5748（65536 倍 ÷ 4 の係数）
                let u = (R &* -1877 &+ G &* -6315 &+ B &* 8192 &+ 32768) &>> 16, v = (R &* 8192 &+ G &* -7441 &+ B &* -751 &+ 32768) &>> 16
                c[2 * x] = UInt8(truncatingIfNeeded: min(255, max(0, u &+ 128)))
                c[2 * x + 1] = UInt8(truncatingIfNeeded: min(255, max(0, v &+ 128)))
            }
        }
    }

    func step(_ t: Double, _ focal: Double) {
        toYUV()
        follower.tracker.cam.f = focal
        let cam = follower.tracker.cam
        let img = YUVImage(y: y, yRow: w, uv: uv, uvRow: w, width: w, height: h)
        let framed = detector?.detect(img).map { LatticeMarker(id: $0.id, corners: $0.corners, side: $0.side) } ?? []
        let marks: [LatticeMarker], fit: LatticeOut
        if let l = learner {
            marks = l.step(t, img, cam, framed)
            fit = l.out
        } else {
            marks = follower.step(t, img, framed)
            fit = follower.out
        }
        out.removeAll(keepingCapacity: true)
        out += [t, cam.f, cam.cx, cam.cy, Double(marks.count), 0]
        for m in marks {
            out.append(Double(m.id))
            out.append(m.side)
            out += m.corners
        }
        out += encodeOut(fit)
        if learner == nil {
            pair.push(t, marks)
            pair.next()?.write(&out)
        }
    }
}

nonisolated(unsafe) private var reader: Reader?
nonisolated(unsafe) private let table = UnsafeMutablePointer<Double>.allocate(capacity: 162)

/// 貼った位置の表（54 × 3）を書く所。start の前に書く
@_expose(wasm, "placement") public func placementAt() -> UnsafeMutablePointer<Double> { table }

/// 読み始める。kind: 0 = センターだけ枠あり・1 = 全部枠なし・2 = 全部枠なしで 54 枚とも違う形（design.ts の bare）。戻り: 画像（RGBA。w × h × 4 バイト）を書く所
@_expose(wasm, "start") public func start(_ w: Int32, _ h: Int32, _ focal: Double, _ kind: Int32, _ markerScale: Double, _ shutter: Double, _ placed: Int32, _ learn: Int32) -> UnsafeMutablePointer<UInt8> {
    let r = Reader(Int(w), Int(h), focal: focal, centers: kind != 0, codes: kind == 2 ? ALL54_CODES : BARE54_CODES, markerScale: markerScale, shutter: shutter, placement: placed != 0 ? (0..<162).map { table[$0] } : nil, learn: learn != 0)
    reader = r
    return r.rgba
}

/// 書いた画像を読む。戻り: 答えの数（Float64）。場所は result
@_expose(wasm, "step") public func step(_ t: Double, _ focal: Double) -> Int32 {
    guard let r = reader else { return 0 }
    r.step(t, focal)
    return Int32(r.out.count)
}

@_expose(wasm, "result") public func result() -> UnsafePointer<Double>? { reader?.out.withUnsafeBufferPointer { $0.baseAddress } }
