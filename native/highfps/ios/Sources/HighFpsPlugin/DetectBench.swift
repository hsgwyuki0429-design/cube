// ネイティブ版だけ: マーカーの検出を Swift で（native/detect の CubeDetect）撮ったフレームに通し、1 枚の時間と、1 秒に何枚読めるかを測る
// （240fps で全部読めるかの試し: docs/native.md の「Swift で読む」）。検出は専用の queue で 1 枚ずつ、前の 1 枚を読み終えていなければ
// そのフレームは読まない（skipped）。読み取りの結果はどこにも渡さない（測るだけ）
import CoreVideo
import CubeDetect
import Foundation

final class DetectBench {
    private let queue = DispatchQueue(label: "cubevision.detectbench", qos: .userInteractive)
    private let live: LiveDetector?
    private let full: QuadDetector?
    private var busy = false
    private let lock = NSLock()
    private var ms: [Double] = []
    private var markers = 0
    private var fullFrames = 0
    private var shrunk = 0
    private var area = 0.0
    private var stage = [Double](repeating: 0, count: 6) // 画素を開く・明るさ・二値化・ラン・連結成分・候補
    private(set) var offered = 0
    private(set) var skipped = 0
    private var first = -1.0
    private var last = 0.0

    /// mode: "live"（直前のマーカーの周りだけ・大きければ縮める。ライブと同じ）か "full"（毎回画像全体）
    init(mode: String) {
        live = mode == "full" ? nil : LiveDetector()
        full = mode == "full" ? QuadDetector() : nil
    }

    /// カメラの queue から呼ぶ
    func offer(_ buf: CVPixelBuffer, _ t: Double) {
        lock.lock()
        offered += 1
        if busy {
            skipped += 1
            lock.unlock()
            return
        }
        busy = true
        lock.unlock()
        queue.async {
            let t0 = DispatchTime.now().uptimeNanoseconds
            CVPixelBufferLockBaseAddress(buf, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
            guard CVPixelBufferGetPlaneCount(buf) >= 2,
                  let y = CVPixelBufferGetBaseAddressOfPlane(buf, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(buf, 1)
            else { return self.done() }
            let img = YUVImage(
                y: y.assumingMemoryBound(to: UInt8.self), yRow: CVPixelBufferGetBytesPerRowOfPlane(buf, 0),
                uv: uv.assumingMemoryBound(to: UInt8.self), uvRow: CVPixelBufferGetBytesPerRowOfPlane(buf, 1),
                width: CVPixelBufferGetWidthOfPlane(buf, 0), height: CVPixelBufferGetHeightOfPlane(buf, 0))
            let t1 = DispatchTime.now().uptimeNanoseconds
            let found: [Marker]
            let s: QuadStats
            if let live = self.live {
                found = live.detect(img)
                s = live.lastStats
                if live.lastFull { self.fullFrames += 1 }
                if live.lastShrink { self.shrunk += 1 }
                self.area += Double(live.lastArea) / Double(img.width * img.height)
            } else {
                found = self.full!.detect(img)
                s = self.full!.stats
                self.fullFrames += 1
                self.area += 1
            }
            let t2 = DispatchTime.now().uptimeNanoseconds
            self.ms.append(Double(t2 - t0) / 1e6)
            self.markers += found.count
            for (k, v) in [Double(t1 - t0) / 1e6, s.msLuma, s.msThresh, s.msRuns, s.msComp, s.msCand].enumerated() { self.stage[k] += v }
            if self.first < 0 { self.first = t }
            self.last = t
            self.done()
        }
    }

    private func done() {
        lock.lock()
        busy = false
        lock.unlock()
    }

    /// 結果（読み終えてから）
    func result(_ done: @escaping ([String: Any]) -> Void) {
        queue.async {
            let n = self.ms.count
            let s = self.ms.sorted()
            let q = { (p: Double) -> Double in n == 0 ? 0 : s[min(n - 1, Int(p * Double(n)))] }
            let r1 = { (x: Double) -> Double in (x * 100).rounded() / 100 }
            let mean = n == 0 ? 0 : s.reduce(0, +) / Double(n)
            let secs = self.last - self.first
            let stageNames = ["open", "luma", "thresh", "runs", "comp", "cand"]
            var stage: [String: Double] = [:]
            for (k, name) in stageNames.enumerated() { stage[name] = r1(n == 0 ? 0 : self.stage[k] / Double(n)) }
            let thermal: String
            switch ProcessInfo.processInfo.thermalState {
            case .nominal: thermal = "nominal"
            case .fair: thermal = "fair"
            case .serious: thermal = "serious"
            case .critical: thermal = "critical"
            @unknown default: thermal = "?"
            }
            done([
                "processed": n, "offered": self.offered, "skipped": self.skipped,
                "readFps": secs > 0 ? r1(Double(n - 1) / secs) : 0,
                "ms": ["mean": r1(mean), "p50": r1(q(0.5)), "p90": r1(q(0.9)), "p99": r1(q(0.99)), "max": r1(s.last ?? 0)],
                "stage": stage,
                "markers": n == 0 ? 0 : r1(Double(self.markers) / Double(n)),
                "fullRate": n == 0 ? 0 : r1(Double(self.fullFrames) / Double(n)),
                "shrinkRate": n == 0 ? 0 : r1(Double(self.shrunk) / Double(n)),
                "area": n == 0 ? 0 : r1(self.area / Double(n)),
                "thermal": thermal,
            ])
        }
    }
}
