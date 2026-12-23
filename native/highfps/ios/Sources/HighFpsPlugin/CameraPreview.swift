// カメラの映像を、JS（canvas と video）を通さずに iPhone が直接映す（docs/native.md の「つなぎ」。→ history の「画面のラグ」）。
// JS を通すと、ソルブ中に端末が忙しいと映像まで 1 秒 20〜28 枚に落ちた。ここでは撮ったフレームを 60fps に間引いて、決まった遅れ（delay）で映す。
// 遅れは、上に重ねるキューブの線（JS が描く）が、そのフレームの読みに間に合うようにするため。
// 置く場所: ページの中の印（.native-cam。中身の高さを 2 倍にしたスクロールの箱）に WebKit が作るスクロールの部品を探し、その中に入れる
// （Capacitor の Google マップと同じやり方）。ページの重なりの順・切り抜き・ずらしがそのまま効く。探せなければ映さず、JS の映像のまま
import AVFoundation
import UIKit
import WebKit

final class CameraPreview {
    static let shared = CameraPreview()

    private final class DisplayView: UIView {
        override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
        var display: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }
    }

    private let queue = DispatchQueue(label: "cubevision.preview", qos: .userInteractive)
    private let lock = NSLock()
    // lock の中
    private var active = false
    private var delay = 0.08
    private var last = -1.0
    private var shownCount = 0
    // main の中
    private var box: UIView?
    private var view: DisplayView?
    // queue の中
    private var layer: AVSampleBufferDisplayLayer?
    private var pool: CVPixelBufferPool?
    private var poolSize = (0, 0)
    private var format: CMVideoFormatDescription?

    /// 映した枚数（確かめ用）
    var shown: Int {
        lock.lock()
        defer { lock.unlock() }
        return shownCount
    }

    /// 印（幅 width・高さ height、中身の高さはその 2 倍）の中に映す。turn: 時計回りに何回（× 90°）回すか。何度呼んでもよい。main で呼ぶ
    func attach(in web: WKWebView, width: Double, height: Double, turn: Int, delay: Double) -> Bool {
        guard let target = CameraPreview.find(in: web, width: width, height: height) else {
            detach()
            return false
        }
        if view == nil {
            let b = UIView()
            b.isUserInteractionEnabled = false
            b.clipsToBounds = true
            let v = DisplayView()
            v.display.videoGravity = .resizeAspectFill
            b.addSubview(v)
            box = b
            view = v
            let l = v.display
            queue.async { self.layer = l }
        }
        guard let box, let view else { return false }
        if box.superview !== target {
            target.addSubview(box)
        } else if target.subviews.last !== box {
            target.bringSubviewToFront(box)
        }
        target.isScrollEnabled = false
        let size = CGSize(width: width, height: height)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        box.frame = CGRect(origin: .zero, size: size)
        view.transform = .identity
        view.bounds = CGRect(origin: .zero, size: turn % 2 == 0 ? size : CGSize(width: size.height, height: size.width))
        view.center = CGPoint(x: size.width / 2, y: size.height / 2)
        view.transform = CGAffineTransform(rotationAngle: .pi / 2 * CGFloat(turn))
        CATransaction.commit()
        lock.lock()
        self.delay = delay
        active = true
        lock.unlock()
        return true
    }

    func detach() {
        lock.lock()
        active = false
        lock.unlock()
        box?.removeFromSuperview()
        let l = view?.display
        queue.async { l?.flushAndRemoveImage() } // 次に映すとき、前の絵を出さない
    }

    private static func find(in web: WKWebView, width: Double, height: Double) -> UIScrollView? {
        var stack: [UIView] = web.scrollView.subviews
        while let v = stack.popLast() {
            if let s = v as? UIScrollView, abs(Double(s.contentSize.width) - width) < 2, abs(Double(s.contentSize.height) - 2 * height) < 2 { return s }
            stack.append(contentsOf: v.subviews)
        }
        return nil
    }

    /// カメラの queue から、撮ったフレームごとに呼ぶ（t: 撮影時刻の秒。ホストの時計）
    func offer(_ buf: CVPixelBuffer, _ t: Double) {
        lock.lock()
        // 240fps の 4 枚に 1 枚（端数で 5 枚に 1 枚にならないように少し短く）
        guard active, t - last > 1 / 60.0 - 0.002 || t < last else {
            lock.unlock()
            return
        }
        last = t
        let at = t + delay
        lock.unlock()
        queue.async { self.show(buf, at) }
    }

    // カメラのバッファは数が限られていて、映すまで持っているとカメラがフレームを落とすので、写してすぐ返す
    private func show(_ buf: CVPixelBuffer, _ at: Double) {
        guard let layer, let copy = duplicate(buf) else { return }
        if format == nil || !CMVideoFormatDescriptionMatchesImageBuffer(format!, imageBuffer: copy) {
            format = nil
            CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: copy, formatDescriptionOut: &format)
        }
        guard let format else { return }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(seconds: at, preferredTimescale: 1_000_000), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: copy, formatDescription: format, sampleTiming: &timing, sampleBufferOut: &sample)
        guard let sample else { return }
        // アプリを離れて戻った後など
        if layer.status == .failed || layer.requiresFlushToResumeDecoding { layer.flush() }
        layer.enqueue(sample)
        lock.lock()
        shownCount += 1
        lock.unlock()
    }

    private func duplicate(_ src: CVPixelBuffer) -> CVPixelBuffer? {
        let w = CVPixelBufferGetWidth(src), h = CVPixelBufferGetHeight(src)
        if pool == nil || poolSize != (w, h) {
            pool = nil
            let attrs: [String: Any] = [
                kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
                kCVPixelBufferPixelFormatTypeKey as String: CVPixelBufferGetPixelFormatType(src),
                kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            ]
            CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &pool)
            poolSize = (w, h)
        }
        guard let pool else { return nil }
        var made: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &made)
        guard let out = made else { return nil }
        CVPixelBufferLockBaseAddress(src, .readOnly)
        CVPixelBufferLockBaseAddress(out, [])
        for p in 0 ..< CVPixelBufferGetPlaneCount(src) {
            guard let a = CVPixelBufferGetBaseAddressOfPlane(src, p), let b = CVPixelBufferGetBaseAddressOfPlane(out, p) else { continue }
            let ra = CVPixelBufferGetBytesPerRowOfPlane(src, p), rb = CVPixelBufferGetBytesPerRowOfPlane(out, p)
            let rows = CVPixelBufferGetHeightOfPlane(src, p)
            if ra == rb {
                memcpy(b, a, ra * rows)
            } else {
                for r in 0 ..< rows { memcpy(b + r * rb, a + r * ra, min(ra, rb)) }
            }
        }
        CVPixelBufferUnlockBaseAddress(out, [])
        CVPixelBufferUnlockBaseAddress(src, .readOnly)
        CVBufferPropagateAttachments(src, out) // 色の決まり（行列など）
        return out
    }
}
