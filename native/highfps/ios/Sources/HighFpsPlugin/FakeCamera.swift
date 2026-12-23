// CI のシミュレーターだけ: カメラの代わりに、動く縞の絵を 240fps で出す（起動の引数 -cvFakeCamera）。映す・受け渡す道を画面まで通して確かめる
#if targetEnvironment(simulator)
import CoreVideo
import Foundation
import QuartzCore

final class FakeCamera {
    static var wanted: Bool { ProcessInfo.processInfo.arguments.contains("-cvFakeCamera") }
    private var timer: DispatchSourceTimer?
    private var pool: CVPixelBufferPool?

    /// センサーの向き（横 1280×720）。縦持ちで見ると左上に白い四角、その下を明るい帯が下へ動く
    func start(on queue: DispatchQueue, _ out: @escaping (CVPixelBuffer, Double) -> Void) {
        let w = 1280, h = 720
        let attrs: [String: Any] = [
            kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ]
        CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &pool)
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now(), repeating: 1 / 60.0)
        t.setEventHandler {
            var made: CVPixelBuffer?
            guard let pool = self.pool, CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &made) == kCVReturnSuccess, let b = made else { return }
            let now = CACurrentMediaTime()
            CVPixelBufferLockBaseAddress(b, [])
            if let y = CVPixelBufferGetBaseAddressOfPlane(b, 0)?.assumingMemoryBound(to: UInt8.self), let c = CVPixelBufferGetBaseAddressOfPlane(b, 1)?.assumingMemoryBound(to: UInt8.self) {
                let ry = CVPixelBufferGetBytesPerRowOfPlane(b, 0), rc = CVPixelBufferGetBytesPerRowOfPlane(b, 1)
                memset(y, 90, ry * h)
                memset(c, 128, rc * h / 2)
                // 縦持ちの (x, y) = センサーの (y, h − 1 − x)
                let bar = Int(now * 400) % w
                for r in 0 ..< h {
                    memset(y + r * ry + bar, 200, min(60, w - bar))
                    if r > h - 160 { memset(y + r * ry + 300, 255, 160) }
                }
                // 緑っぽく（JS の映像と見分けるためではなく、色の面が合っているかを見る）
                for r in 0 ..< h / 2 { for x in stride(from: 0, to: w, by: 2) { c[r * rc + x] = 90; c[r * rc + x + 1] = 90 } }
            }
            CVPixelBufferUnlockBaseAddress(b, [])
            out(b, now)
        }
        t.resume()
        timer = t
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }
}
#endif
