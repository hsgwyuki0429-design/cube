// ネイティブがカメラを持ち、フレームを WebView（JS）へ渡す「つなぎ」の試し（docs/native.md の「240fps を前提にする設計」）。
// iOS では WebView の getUserMedia とネイティブの AVCaptureSession が同じカメラを同時に使えないので、240fps で録画するには
// ネイティブがカメラを持ち、JS のライブには間引いたフレームを渡す必要がある。ここではその費用を実機で測る:
//   - AVCaptureVideoDataOutput で受けた全フレームを AVAssetWriter（HEVC）に書く（落ちた枚数を数える）
//   - JS は cvframe://f/latest?after=通し番号 を fetch して、いちばん新しいフレームの NV12 を受け取る（WKURLSchemeHandler）
// 受け口は App の MainViewController が WebView を作るときに登録する（ios/App/App/MainViewController.swift）。
import AVFoundation
import Foundation
import WebKit

public final class FrameServer: NSObject, WKURLSchemeHandler {
    public static let shared = FrameServer()
    public static let scheme = "cvframe"

    private let lock = NSLock()
    private var latest: CVPixelBuffer?
    private var latestSeq = 0
    private var latestPts = 0.0
    private(set) var served = 0

    func publish(_ buf: CVPixelBuffer, seq: Int, pts: Double) {
        lock.lock()
        latest = buf
        latestSeq = seq
        latestPts = pts
        lock.unlock()
    }

    func clear() {
        lock.lock()
        latest = nil
        lock.unlock()
    }

    func resetServed() { served = 0 }

    public func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let after = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "after" }.flatMap { Int($0.value ?? "") } ?? -1
        lock.lock()
        let buf = latest
        let seq = latestSeq
        let pts = latestPts
        lock.unlock()
        var headers: [String: String] = [
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "X-Seq, X-Pts, X-Width, X-Height, X-Stride",
            "Cache-Control": "no-store",
        ]
        guard let b = buf, seq > after else {
            let r = HTTPURLResponse(url: url, statusCode: 204, httpVersion: "HTTP/1.1", headerFields: headers)!
            task.didReceive(r)
            task.didFinish()
            return
        }
        // NV12（Y の面の後に UV の面）を詰めて 1 つのバイト列にする
        CVPixelBufferLockBaseAddress(b, .readOnly)
        let w = CVPixelBufferGetWidth(b)
        let h = CVPixelBufferGetHeight(b)
        var data = Data(capacity: w * h * 3 / 2)
        for plane in 0 ..< min(2, CVPixelBufferGetPlaneCount(b)) {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(b, plane) else { continue }
            let stride = CVPixelBufferGetBytesPerRowOfPlane(b, plane)
            let rows = CVPixelBufferGetHeightOfPlane(b, plane)
            let rowBytes = plane == 0 ? w : (w + 1) / 2 * 2
            if stride == rowBytes {
                data.append(base.assumingMemoryBound(to: UInt8.self), count: stride * rows)
            } else {
                for r in 0 ..< rows { data.append(base.advanced(by: r * stride).assumingMemoryBound(to: UInt8.self), count: rowBytes) }
            }
        }
        CVPixelBufferUnlockBaseAddress(b, .readOnly)
        headers["Content-Type"] = "application/octet-stream"
        headers["Content-Length"] = String(data.count)
        headers["X-Seq"] = String(seq)
        headers["X-Pts"] = String(format: "%.6f", pts)
        headers["X-Width"] = String(w)
        headers["X-Height"] = String(h)
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(r)
        task.didReceive(data)
        task.didFinish()
        served += 1
    }

    public func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// 測るだけのカメラ: 高い fps で受けて HEVC に書きながら、いちばん新しいフレームを FrameServer に出す
final class FrameProbe: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let output = AVCaptureVideoDataOutput()
    private let queue = DispatchQueue(label: "cubevision.frameprobe")
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var started = false
    private var seq = 0
    private var dropped = 0
    private var written = 0
    private var notReady = 0
    private var firstPts = -1.0
    private var lastPts = 0.0
    private var url: URL?
    private(set) var chosen: (width: Int32, height: Int32, fps: Double) = (0, 0, 0)

    func start(fps wantFps: Double, minWidth: Int32, record: Bool) throws {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            throw NSError(domain: "probe", code: 1, userInfo: [NSLocalizedDescriptionKey: "背面カメラがありません"])
        }
        func maxFps(_ f: AVCaptureDevice.Format) -> Double { f.videoSupportedFrameRateRanges.map { $0.maxFrameRate }.max() ?? 0 }
        func dims(_ f: AVCaptureDevice.Format) -> CMVideoDimensions { CMVideoFormatDescriptionGetDimensions(f.formatDescription) }
        let wide = device.formats.filter { dims($0).width >= minWidth }
        let fast = wide.filter { maxFps($0) >= wantFps - 0.5 }
        let format = !fast.isEmpty
            ? fast.min { a, b in
                let da = dims(a), db = dims(b)
                if da.width * da.height != db.width * db.height { return da.width * da.height < db.width * db.height }
                return maxFps(a) > maxFps(b)
            }
            : wide.max { maxFps($0) < maxFps($1) }
        guard let format else { throw NSError(domain: "probe", code: 2, userInfo: [NSLocalizedDescriptionKey: "使える形式がありません"]) }
        let fps = min(wantFps, maxFps(format))

        session.beginConfiguration()
        session.sessionPreset = .inputPriority
        let camInput = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(camInput) else {
            session.commitConfiguration()
            throw NSError(domain: "probe", code: 3, userInfo: [NSLocalizedDescriptionKey: "カメラをつなげません"])
        }
        session.addInput(camInput)
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            throw NSError(domain: "probe", code: 4, userInfo: [NSLocalizedDescriptionKey: "フレームを受けられません"])
        }
        session.addOutput(output)
        try device.lockForConfiguration()
        device.activeFormat = format
        let d = CMTime(value: 1000, timescale: CMTimeScale(fps * 1000))
        device.activeVideoMinFrameDuration = d
        device.activeVideoMaxFrameDuration = d
        device.unlockForConfiguration()
        if let c = output.connection(with: .video), c.isVideoStabilizationSupported { c.preferredVideoStabilizationMode = .off }
        session.commitConfiguration()

        let dm = dims(format)
        chosen = (dm.width, dm.height, fps)
        if record {
            let u = FileManager.default.temporaryDirectory.appendingPathComponent("cubevision-probe-\(Int(Date().timeIntervalSince1970)).mov")
            try? FileManager.default.removeItem(at: u)
            let w = try AVAssetWriter(outputURL: u, fileType: .mov)
            let i = AVAssetWriterInput(mediaType: .video, outputSettings: [
                AVVideoCodecKey: AVVideoCodecType.hevc,
                AVVideoWidthKey: Int(dm.width),
                AVVideoHeightKey: Int(dm.height),
                AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 40_000_000, AVVideoExpectedSourceFrameRateKey: Int(fps)],
            ])
            i.expectsMediaDataInRealTime = true
            if w.canAdd(i) { w.add(i) }
            writer = w
            input = i
            url = u
        }
        FrameServer.shared.resetServed()
        session.startRunning()
    }

    func stop(completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            self.session.stopRunning()
            FrameServer.shared.clear()
            var r: [String: Any] = [
                "width": self.chosen.width, "height": self.chosen.height, "fps": self.chosen.fps,
                "captured": self.seq, "dropped": self.dropped, "written": self.written, "notReady": self.notReady,
                "served": FrameServer.shared.served,
                "seconds": self.firstPts < 0 ? 0 : self.lastPts - self.firstPts,
            ]
            guard let w = self.writer, self.started else { return completion(r) }
            self.input?.markAsFinished()
            w.finishWriting {
                r["recorded"] = w.status == .completed
                if let u = self.url {
                    r["path"] = u.absoluteString
                    r["bytes"] = (try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int) ?? 0
                }
                completion(r)
            }
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        let pts = CMSampleBufferGetPresentationTimeStamp(sample)
        let t = CMTimeGetSeconds(pts)
        if firstPts < 0 { firstPts = t }
        lastPts = t
        seq += 1
        if let w = writer, let i = input {
            if !started {
                w.startWriting()
                w.startSession(atSourceTime: pts)
                started = true
            }
            if i.isReadyForMoreMediaData, i.append(sample) { written += 1 } else { notReady += 1 }
        }
        if let buf = CMSampleBufferGetImageBuffer(sample) { FrameServer.shared.publish(buf, seq: seq, pts: t) }
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        dropped += 1
    }
}
