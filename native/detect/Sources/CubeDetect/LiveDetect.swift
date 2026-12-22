// ライブの検出のしかた（src/vision/arucoFrame.ts の liveMarkers の検出の部分）: 直前のフレームのマーカーの範囲を広げた切り出しで検出し、
// マーカーが大きく映っていれば切り出しを縦横半分に縮めてから。切り出しの縁の近くにマーカーがある・何も見つからなければ全体でやり直す
import Foundation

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
        var stats = QuadStats()
        func add(_ s: QuadStats) {
            stats.runs += s.runs; stats.components += s.components; stats.candidates += s.candidates; stats.decoded += s.decoded
            stats.msLuma += s.msLuma; stats.msThresh += s.msThresh; stats.msRuns += s.msRuns; stats.msComp += s.msComp; stats.msCand += s.msCand
        }
        defer { lastStats = stats }
        lastShrink = false
        if let b = box {
            let m = max(LiveDetector.margin * b.side, LiveDetector.marginMin * Double(max(img.width, img.height)))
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
                let e = LiveDetector.edge * b.side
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
