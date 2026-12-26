// ライブの検出のしかた（src/vision/arucoFrame.ts の liveMarkers の検出の部分）: 直前のフレームのマーカーの範囲を広げた切り出しで検出し、
// マーカーが大きく映っていれば切り出しを縦横半分に縮めてから。切り出しの縁の近くにマーカーがある・何も見つからなければ全体でやり直す
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

public final class LiveDetector {
    public let det: QuadDetector
    private var box: (x0: Double, y0: Double, x1: Double, y1: Double, side: Double, small: Double)?
    private var scratch = [UInt8]()
    /// 直前の detect の様子: 全体で検出した・縮めた・切り出しの面積（画素）・段ごとの時間（全体でやり直した分も足す）
    public private(set) var lastFull = false
    public private(set) var lastShrink = false
    public private(set) var lastArea = 0
    public private(set) var lastStats = QuadStats()
    /// 直前の detect の ID の読めない四角（検出の options.unread のときだけ。画像全体の座標）
    public private(set) var unread: [UnreadQuad] = []

    /// 小さいシール: 見つけたマーカーと四角を、真ん中を中心にこの倍率に広げて、今のシール（一辺 13.4mm）の大きさに直して返す。
    /// 後の当てはめ・層の読み・JS は、どの大きさのシールでも同じ寸法で動く（決め方は src/aruco/design.ts の markerScale。1 = 今のシール）
    public var markerScale = 1.0

    /// 青い面の枠の外にふちがないシール: 青みを足した明るさで検出する（YUVImage.blueLift。カメラの YUV だけ）
    public var blueBody = false
    /// 読めたマーカーの黒い枠の色（r g b。ならした値）
    private(set) var ink = [45.0, 45.0, 45.0]
    static let inkKeep = 0.9

    /// シールの貼った位置: ID ごとに 3 つ（右へのずれ・下へのずれ（マスの間隔 = 1）・時計回りの傾き（ラジアン））。大きさを直した後の四隅を、
    /// マスの真ん中にまっすぐ貼ってあったら写る所に直して返す（決め方・覚え方は src/track/shape/placement.ts。nil = 直さない）
    public var placement: [Double]?

    static let margin = 2.5
    static let marginMin = 0.06
    static let edge = 1.0
    public static let shrinkSide = 40.0
    /// マーカーがどれもこれより大きく映っていれば切り出しを半分に縮める（ライブ）。精密解析と同じにするときは .infinity（縮めない: 角が粗くなる）
    public var shrinkSide = LiveDetector.shrinkSide

    public init(options: QuadOptions = QuadOptions(), shrinkSide: Double = LiveDetector.shrinkSide) {
        det = QuadDetector(options: options)
        self.shrinkSide = shrinkSide
    }

    public func reset() { box = nil }

    public func detect(_ img: PixelImage) -> [Marker] {
        var seen = img
        let yuv = blueBody ? img as? YUVImage : nil
        if var y = yuv {
            y.blueLift = LiveDetector.lift(ink)
            seen = y
        }
        let found = detectRaw(seen)
        if let y = yuv { learnInk(y, found) }
        if markerScale == 1 { return straightened(found) }
        unread = unread.map { UnreadQuad(corners: LiveDetector.grow($0.corners, markerScale), side: $0.side * markerScale) }
        return straightened(found.map { m in
            var g = m
            g.corners = LiveDetector.grow(m.corners, markerScale)
            g.side = m.side * markerScale
            return g
        })
    }

    /// 黒の色 → 青みを足した明るさが、黒では元の明るさ max(R, G, B) と同じになる足し分
    static func lift(_ k: [Double]) -> Int {
        Int((max(k[0], max(k[1], k[2])) - (k[2] + (k[2] - k[0]) / 2)).rounded())
    }

    /// 読めたマーカーの枠（5×5 の外側の 16 マス）の真ん中の色を平均して、黒の色をならす
    private func learnInk(_ img: YUVImage, _ ms: [Marker]) {
        var sum = [0.0, 0.0, 0.0]
        var n = 0.0
        for m in ms {
            let c = m.corners
            for i in 0..<5 {
                for j in 0..<5 where i == 0 || i == 4 || j == 0 || j == 4 {
                    let u = (Double(j) + 0.5) / 5, v = (Double(i) + 0.5) / 5
                    let a = (1 - u) * (1 - v), b = u * (1 - v), d = u * v, e = (1 - u) * v
                    let x = Int((a * c[0] + b * c[2] + d * c[4] + e * c[6]).rounded()), y = Int((a * c[1] + b * c[3] + d * c[5] + e * c[7]).rounded())
                    guard x >= 0, y >= 0, x < img.width, y < img.height else { continue }
                    let p = img.rgb(x, y)
                    sum[0] += Double(p.r); sum[1] += Double(p.g); sum[2] += Double(p.b)
                    n += 1
                }
            }
        }
        guard n > 0 else { return }
        for k in 0..<3 { ink[k] = ink[k] * LiveDetector.inkKeep + sum[k] / n * (1 - LiveDetector.inkKeep) }
    }

    private func straightened(_ ms: [Marker]) -> [Marker] {
        guard let p = placement, p.count == 162 else { return ms }
        return ms.map { m in
            let o = m.id * 3
            guard m.id >= 0, m.id < 54, p[o] != 0 || p[o + 1] != 0 || p[o + 2] != 0 else { return m }
            var g = m
            g.corners = LiveDetector.straighten(m.corners, p[o], p[o + 1], p[o + 2])
            return g
        }
    }

    /// 読めた四隅 → 真ん中にまっすぐ貼ってあったときの四隅（src/track/shape/placement.ts の straighten と同じ）
    static func straighten(_ c: [Double], _ dx: Double, _ dy: Double, _ turn: Double) -> [Double] {
        let x = (c[0] + c[2] + c[4] + c[6]) / 4, y = (c[1] + c[3] + c[5] + c[7]) / 4
        let k = 1 / (2 * MARKER_SIDE), h = MARKER_SIDE / 2
        let rx = (c[2] - c[0] + c[4] - c[6]) * k, ry = (c[3] - c[1] + c[5] - c[7]) * k
        let bx = (c[6] - c[0] + c[4] - c[2]) * k, by = (c[7] - c[1] + c[5] - c[3]) * k
        let cs = cos(turn), sn = sin(turn)
        var out = [Double]()
        out.reserveCapacity(8)
        for (px, py) in [(-h, -h), (h, -h), (h, h), (-h, h)] {
            let u = cs * (px - dx) + sn * (py - dy)
            let v = cs * (py - dy) - sn * (px - dx)
            out.append(x + rx * u + bx * v)
            out.append(y + ry * u + by * v)
        }
        return out
    }

    /// 四隅を、その真ん中を中心に k 倍に広げる（src/aruco/design.ts の growCorners と同じ）
    static func grow(_ c: [Double], _ k: Double) -> [Double] {
        let x = (c[0] + c[2] + c[4] + c[6]) / 4, y = (c[1] + c[3] + c[5] + c[7]) / 4
        return c.enumerated().map { i, v in i % 2 == 0 ? x + (v - x) * k : y + (v - y) * k }
    }

    private func detectRaw(_ img: PixelImage) -> [Marker] {
        var stats = QuadStats()
        func add(_ s: QuadStats) {
            stats.runs += s.runs; stats.components += s.components; stats.candidates += s.candidates; stats.decoded += s.decoded
            stats.msLuma += s.msLuma; stats.msThresh += s.msThresh; stats.msRuns += s.msRuns; stats.msComp += s.msComp; stats.msCand += s.msCand
        }
        defer { lastStats = stats }
        lastShrink = false
        if let b = box {
            let m = max(LiveDetector.margin * b.side * markerScale, LiveDetector.marginMin * Double(max(img.width, img.height)))
            let x0 = max(0, Int((b.x0 - m).rounded(.down))), y0 = max(0, Int((b.y0 - m).rounded(.down)))
            let x1 = min(img.width, Int((b.x1 + m).rounded(.up))), y1 = min(img.height, Int((b.y1 + m).rounded(.up)))
            if (x1 - x0) * (y1 - y0) < img.width * img.height * 8 / 10 {
                let r = Region(x: x0, y: y0, w: x1 - x0, h: y1 - y0)
                var found: [Marker]
                if b.small >= shrinkSide {
                    lastShrink = true
                    let w = r.w >> 1, h = r.h >> 1
                    if scratch.count < w * h * 4 { scratch = [UInt8](repeating: 0, count: w * h * 4) }
                    found = scratch.withUnsafeMutableBufferPointer { p -> [Marker] in
                        img.halve(into: p.baseAddress!, region: r)
                        return det.detect(PackedImage(data: UnsafePointer(p.baseAddress!), width: w, height: h, rowBytes: w * 4))
                    }
                    for k in found.indices {
                        found[k].corners = found[k].corners.enumerated().map { i, v in jsRound((v * 2 + 0.5 + Double(i % 2 == 1 ? r.y : r.x)) * 10) / 10 }
                        found[k].side *= 2
                    }
                    unread = det.unread.map { q in
                        UnreadQuad(corners: q.corners.enumerated().map { i, v in jsRound((v * 2 + 0.5 + Double(i % 2 == 1 ? r.y : r.x)) * 10) / 10 }, side: q.side * 2)
                    }
                } else {
                    found = det.detect(img, region: r)
                    unread = det.unread
                }
                add(det.stats)
                let e = LiveDetector.edge * b.side * markerScale
                let near = found.contains { mk in
                    stride(from: 0, to: 8, by: 2).contains { i in
                        (mk.corners[i] - Double(r.x) < e && r.x > 0) || (Double(x1) - mk.corners[i] < e && x1 < img.width)
                            || (mk.corners[i + 1] - Double(r.y) < e && r.y > 0) || (Double(y1) - mk.corners[i + 1] < e && y1 < img.height)
                    }
                }
                if !found.isEmpty && !near {
                    lastFull = false
                    lastArea = r.w * r.h
                    remember(found)
                    return found
                }
            }
        }
        let found = det.detect(img)
        unread = det.unread
        add(det.stats)
        lastFull = true
        lastArea = img.width * img.height
        remember(found)
        return found
    }

    private func remember(_ ms: [Marker]) {
        guard !ms.isEmpty else { return box = nil }
        var x0 = Double.infinity, y0 = Double.infinity, x1 = -Double.infinity, y1 = -Double.infinity
        for m in ms {
            for k in 0..<4 {
                x0 = min(x0, m.corners[k * 2]); x1 = max(x1, m.corners[k * 2])
                y0 = min(y0, m.corners[k * 2 + 1]); y1 = max(y1, m.corners[k * 2 + 1])
            }
        }
        let sides = ms.map(\.side).sorted()
        box = (x0, y0, x1, y1, sides[sides.count / 2], sides[sides.count / 10])
    }
}
