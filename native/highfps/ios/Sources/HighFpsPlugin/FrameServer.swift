// ネイティブがカメラを持ち、フレームを WebView（JS）へ渡す「つなぎ」の試し（docs/native.md の「つなぎ」）。
// iOS では WebView の getUserMedia とネイティブの AVCaptureSession が同じカメラを同時に使えないので、240fps で録画するには
// ネイティブがカメラを持ち、JS のライブには間引いたフレームを渡す必要がある。ここではその費用を実機で測る:
//   - AVCaptureVideoDataOutput で受けた全フレームを AVAssetWriter（HEVC）に書く（落ちた枚数を数える）
//   - JS は cvframe://localhost/latest?after=通し番号 を fetch して、いちばん新しいフレームの NV12 を受け取る（WKURLSchemeHandler）。
//     受け口は App の MainViewController が WebView を作るときに登録する（ios/App/App/MainViewController.swift）。ホストは localhost にする
//     （ページ capacitor://localhost が安全な文脈なのはホストが localhost だから。cvframe://f は iOS 18.7 の実機で Load failed: docs/history.md）
//   - それでも受け取れない端末のために、127.0.0.1 だけで待つ小さな HTTP サーバー（LoopbackServer.swift）も同じ答えを返す
import AVFoundation
import Foundation
import QuartzCore
import UIKit
import simd
import WebKit

public final class FrameServer: NSObject, WKURLSchemeHandler {
    public static let shared = FrameServer()
    public static let scheme = "cvframe"

    private let lock = NSLock()
    private var latest: CVPixelBuffer?
    private var latestSeq = 0
    private var latestPts = 0.0
    private var servedCount = 0
    /// Swift で読んだフレーム（NativeReader）。/reads?after=通し番号 で返す
    private var readerRef: NativeReader?
    var reader: NativeReader? {
        get { lock.lock(); defer { lock.unlock() }; return readerRef }
        set { lock.lock(); readerRef = newValue; lock.unlock() }
    }
    /// 受け口ごとに届いた問い合わせの数（実機で「届いていない」のか「返したのに JS で失敗した」のかを分ける）
    private var hits: [String: Int] = [:]

    var served: Int {
        lock.lock()
        defer { lock.unlock() }
        return servedCount
    }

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

    func resetServed() {
        lock.lock()
        servedCount = 0
        hits = [:]
        lock.unlock()
    }

    /// 受け口ごとの問い合わせの数（scheme・loopback と、そのうちの OPTIONS）
    public func requestCounts() -> [String: Int] {
        lock.lock()
        defer { lock.unlock() }
        return hits
    }

    public struct Reply {
        public let status: Int
        public let headers: [String: String]
        public let body: Data?
    }

    /// どの受け口（cvframe:// の WKURLSchemeHandler・127.0.0.1 の HTTP）でも同じ答え。
    /// ページ（capacitor://localhost）から見ると別のオリジンなので、CORS の答えを付ける（OPTIONS の下見にも答える）
    public func reply(method: String, query: [URLQueryItem], via: String, path: String = "/latest") -> Reply {
        var headers: [String: String] = [
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Allow-Private-Network": "true",
            "Access-Control-Max-Age": "600",
            "Access-Control-Expose-Headers": "X-Seq, X-Pts, X-Now, X-Width, X-Height",
            "Cache-Control": "no-store",
        ]
        let after = query.first { $0.name == "after" }.flatMap { Int($0.value ?? "") } ?? -1
        // Swift で読んだフレーム（NativeReader.swift の書き方。X-Seq は入れた最後の通し番号）
        if path.hasSuffix("/reads") {
            lock.lock()
            hits[via + "Reads", default: 0] += 1
            let rd = readerRef
            lock.unlock()
            guard method != "OPTIONS", let r = rd?.reads(after: after) else { return Reply(status: 204, headers: headers, body: nil) }
            headers["Content-Type"] = "application/octet-stream"
            headers["X-Seq"] = String(r.last)
            return Reply(status: 200, headers: headers, body: r.data)
        }
        lock.lock()
        hits[via, default: 0] += 1
        if method == "OPTIONS" { hits[via + "Options", default: 0] += 1 }
        let buf = latest
        let seq = latestSeq
        let pts = latestPts
        lock.unlock()
        guard method != "OPTIONS", let b = buf, seq > after else { return Reply(status: 204, headers: headers, body: nil) }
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
        headers["X-Seq"] = String(seq)
        headers["X-Pts"] = String(format: "%.6f", pts)
        headers["X-Now"] = String(format: "%.6f", CACurrentMediaTime())
        headers["X-Width"] = String(w)
        headers["X-Height"] = String(h)
        lock.lock()
        servedCount += 1
        lock.unlock()
        return Reply(status: 200, headers: headers, body: data)
    }

    public func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let r = reply(method: task.request.httpMethod ?? "GET", query: items, via: "scheme", path: url.path)
        var headers = r.headers
        if let body = r.body { headers["Content-Length"] = String(body.count) }
        let res = HTTPURLResponse(url: url, statusCode: r.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(res)
        if let body = r.body { task.didReceive(body) }
        task.didFinish()
    }

    public func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    /// CI のシミュレーターでの確かめ用: 小さな NV12 のフレームを 1 枚出す（カメラがなくても 200 の答えを試せる）
    public func publishTestFrame() {
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, 64, 48, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, nil, &pb)
        if let pb { publish(pb, seq: 1, pts: CACurrentMediaTime()) }
    }
}

/// ネイティブのカメラ: 高い fps で受け、いちばん新しいフレームを FrameServer に出す。録画（HEVC）は recStart〜recStop の間だけ。
/// 時刻は撮影時刻（ホストの時計の秒。CACurrentMediaTime と同じ軸）のまま書く
final class NativeCamera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let output = AVCaptureVideoDataOutput()
    // 優先度は読む処理（NativeReader の検出・当てはめ）より低くしない: 受け取りが待たされると、遅れたフレームをカメラが捨てる
    private let queue = DispatchQueue(label: "cubevision.nativecamera", qos: .userInteractive)
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var recUrl: URL?
    private var recStarted = false
    private var recFirst = -1.0
    private var recLast = 0.0
    private var recCaptured = 0
    private var written = 0
    private var notReady = 0
    // 録画の間にカメラが捨てたフレーム（理由ごと）と、録画を始めたときの熱
    private var recDrops: [String: Int] = [:]
    private var recThermal = ""
    private var recLooks: [[Double]] = [] // 録画の間の撮り方を 1 秒ごとに（logLook）
    private var recLoad: (at: Double, cpu: Double, reader: NativeReader?, work: (frames: Int, detect: Double, fit: Double)) = (0, 0, nil, (0, 0, 0))
    private var recBattery: [String: Any] = [:]
    private var seq = 0
    private var dropped = 0
    private var firstPts = -1.0
    private var lastPts = 0.0
    private(set) var chosen: (width: Int32, height: Int32, fps: Double) = (0, 0, 0)
    /// 撮れている映像の横（バッファの長い辺）の画角（度。ズームとゆがみの補正の後）。Swift で読むときの焦点距離に使う
    private(set) var fov: Double = 0
    /// 使っているレンズと倍率の詳しい値（camStart の答え・書き出しのメタデータ camera.lens に入る）
    private(set) var lensInfo: [String: Any] = [:]
    /// iPhone が 1 枚ごとに付ける焦点距離と光軸の位置（画素。fx・cx・cy）。0.5・2 倍のときだけ受け取る（queue の中で書く）
    private var intrinsic: (fx: Double, cx: Double, cy: Double)?
    private var wantIntrinsic = false
    var intrinsics: (fx: Double, cx: Double, cy: Double)? { queue.sync { intrinsic } }
    private var device: AVCaptureDevice?
    #if targetEnvironment(simulator)
    private let fake = FakeCamera()
    #endif
    // 撮り方（setLook）のシャッターの上限（秒。0 = 撮る fps のまま）と、変えられなかった理由
    private var maxShutter = 0.0
    private var lookError: String?
    /// 撮ったフレームごとに呼ぶ（カメラの queue の上で。重い処理は別の queue に回すこと: DetectBench.swift）
    var frameHook: ((CVPixelBuffer, Double) -> Void)?

    /// zoom: 倍率。1 未満は超広角のレンズ（0.5 倍）、1 以上は広角のレンズをその倍率まで切り出す（2 倍）
    func start(fps wantFps: Double, minWidth: Int32, zoom: Double = 1) throws {
        #if targetEnvironment(simulator)
        if FakeCamera.wanted {
            chosen = (1280, 720, 60)
            fov = 70
            lensInfo = ["zoom": 1.0]
            FrameServer.shared.resetServed()
            fake.start(on: queue) { [weak self] buf, t in self?.got(buf, t) }
            return
        }
        #endif
        let ultra = zoom < 1
        guard let device = AVCaptureDevice.default(ultra ? .builtInUltraWideCamera : .builtInWideAngleCamera, for: .video, position: .back) else {
            throw NSError(domain: "camera", code: 1, userInfo: [NSLocalizedDescriptionKey: ultra ? "0.5 倍のカメラがありません" : "背面カメラがありません"])
        }
        let crop = ultra ? 1 : zoom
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
        guard let format else { throw NSError(domain: "camera", code: 2, userInfo: [NSLocalizedDescriptionKey: "使える形式がありません"]) }
        let fps = min(wantFps, maxFps(format))

        session.beginConfiguration()
        session.sessionPreset = .inputPriority
        let camInput = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(camInput) else {
            session.commitConfiguration()
            throw NSError(domain: "camera", code: 3, userInfo: [NSLocalizedDescriptionKey: "カメラをつなげません"])
        }
        session.addInput(camInput)
        self.device = device
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            throw NSError(domain: "camera", code: 4, userInfo: [NSLocalizedDescriptionKey: "フレームを受けられません"])
        }
        session.addOutput(output)
        try device.lockForConfiguration()
        // 超広角の端の曲がりは iPhone に直させる（既定でオン。使える端末だけ）
        if device.isGeometricDistortionCorrectionSupported { device.isGeometricDistortionCorrectionEnabled = true }
        device.activeFormat = format
        let d = CMTime(value: 1000, timescale: CMTimeScale(fps * 1000))
        device.activeVideoMinFrameDuration = d
        device.activeVideoMaxFrameDuration = d
        if device.isFocusModeSupported(.continuousAutoFocus) { device.focusMode = .continuousAutoFocus }
        // 露出と色合いは、前に止めた設定が端末に残ることがある（12/25 の実機: 固定をやめた次のソルブも 1/2000 秒のままだった）ので、いつも自動に戻す
        if device.isExposureModeSupported(.continuousAutoExposure) { device.exposureMode = .continuousAutoExposure }
        if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) { device.whiteBalanceMode = .continuousAutoWhiteBalance }
        device.setExposureTargetBias(0, completionHandler: nil)
        // 倍率は形式を決めた後に（形式を変えると 1 に戻る）
        let factor = max(device.minAvailableVideoZoomFactor, min(device.maxAvailableVideoZoomFactor, CGFloat(crop)))
        device.videoZoomFactor = factor
        device.unlockForConfiguration()
        if let c = output.connection(with: .video), c.isVideoStabilizationSupported { c.preferredVideoStabilizationMode = .off }
        if zoom != 1, let c = output.connection(with: .video), c.isCameraIntrinsicMatrixDeliverySupported {
            c.isCameraIntrinsicMatrixDeliveryEnabled = true
            wantIntrinsic = true
        }
        session.commitConfiguration()
        let dm = dims(format)
        chosen = (dm.width, dm.height, fps)
        // 超広角はゆがみの補正（既定でオン）で画角が変わる
        let corrected = device.isGeometricDistortionCorrectionEnabled
        let base = Double(corrected ? format.geometricDistortionCorrectedVideoFieldOfView : format.videoFieldOfView)
        fov = 2 * atan(tan(base * .pi / 360) / Double(factor)) * 180 / .pi
        var lens: [String: Any] = [
            "zoom": ultra ? zoom : Double(factor), "lens": ultra ? "ultraWide" : "wide", "fov": fov, "formatFov": Double(format.videoFieldOfView),
            "correctedFov": Double(format.geometricDistortionCorrectedVideoFieldOfView), "corrected": corrected,
            // この倍率を超えると、画素を引き伸ばすだけになる（形式ごと）
            "upscaleAt": Double(format.videoZoomFactorUpscaleThreshold), "binned": format.isVideoBinned,
        ]
        if #available(iOS 16.0, *) { lens["nativeZooms"] = format.secondaryNativeResolutionZoomFactors.map { Double($0) } }
        lensInfo = lens
        FrameServer.shared.resetServed()
        session.startRunning()
    }

    /// 撮り方（設定の「カメラの撮り方」・自動の比べ: src/app/camLook.ts）。露出はいつも自動で、その決め方だけを変える:
    /// - maxShutter: シャッターの上限（秒。0 = 撮る fps のまま）。足りない明るさは iPhone が ISO を上げて補う
    /// - bias: 明るさの目標（EV。−1 で半分の明るさ。照り返しで白く飛ぶのを減らす）
    /// - torch: ライトの強さ（0〜1。0 = 消す）。熱いと iPhone が断ることがあるので、実際の強さは recStop の look で見る
    func setLook(maxShutter: Double, bias: Double, torch: Double, done: @escaping ([String: Any]) -> Void) {
        queue.async {
            guard let d = self.device else { return done([:]) }
            self.maxShutter = maxShutter
            self.lookError = nil
            do {
                try d.lockForConfiguration()
                self.capShutter(d)
                d.setExposureTargetBias(max(d.minExposureTargetBias, min(d.maxExposureTargetBias, Float(bias))), completionHandler: nil)
                NativeCamera.setTorch(d, Float(torch))
                d.unlockForConfiguration()
            } catch {
                self.lookError = error.localizedDescription
            }
            done(self.lookNow(d))
        }
    }

    // シャッターの上限（lockForConfiguration の中で）。形式の出せる範囲の外を渡すと落ちるので、範囲の中のときだけ
    private func capShutter(_ d: AVCaptureDevice) {
        let frame = CMTime(value: 1000, timescale: CMTimeScale(chosen.fps * 1000))
        let top = maxShutter > 0 ? CMTimeMinimum(frame, CMTimeMakeWithSeconds(maxShutter, preferredTimescale: 1_000_000)) : frame
        if CMTimeCompare(top, d.activeFormat.minExposureDuration) >= 0, CMTimeCompare(top, d.activeFormat.maxExposureDuration) <= 0 { d.activeMaxExposureDuration = top }
    }

    // ライト（lockForConfiguration の中で）
    private static func setTorch(_ d: AVCaptureDevice, _ level: Float) {
        guard d.hasTorch else { return }
        if level > 0 {
            if d.isTorchAvailable, d.isTorchModeSupported(.on) { try? d.setTorchModeOn(level: min(1, level)) }
        } else if d.torchMode != .off, d.isTorchModeSupported(.off) {
            d.torchMode = .off
        }
    }

    // 今の撮り方（頼んだシャッターの上限・明るさの目標・実際に点いているライトの強さ）
    private func lookNow(_ d: AVCaptureDevice) -> [String: Any] {
        var r: [String: Any] = ["maxShutter": maxShutter, "bias": Double(d.exposureTargetBias), "torch": NativeCamera.torchNow(d)]
        if d.hasTorch, !d.isTorchAvailable { r["torchBlocked"] = true } // 熱いなどで、iPhone がライトを使わせない
        if let e = lookError { r["error"] = e }
        return r
    }

    // 録画の間の撮り方（queue の中。1 秒ごと・10 分まで）: 始めからの秒・シャッター（秒）・ISO・点いているライトの強さ・熱（0〜3）。
    // 熱で途中からライトが消える・弱まることがあるので、止めたときの値だけでは足りない
    private func logLook(_ t: Double) {
        guard recLooks.count < 600, t >= Double(recLooks.count), let d = device else { return }
        recLooks.append([t, CMTimeGetSeconds(d.exposureDuration), Double(d.iso), NativeCamera.torchNow(d), Double(ProcessInfo.processInfo.thermalState.rawValue)])
    }

    private static func torchNow(_ d: AVCaptureDevice) -> Double { d.hasTorch && d.torchMode == .on ? Double(d.torchLevel) : 0 }

    /// 撮る速さを変える（1 秒 want 枚。形式の出せる範囲と、始めたときの fps まで）。リザルト画面を見ている間など、全部のフレームが要らないときに
    /// 熱を減らす。録画の間は変えない。シャッターは撮るときの fps より長くしない（戻したときに明るさが揺れない）。戻り値: 今の fps
    func setPace(_ want: Double, done: @escaping (Double) -> Void) {
        queue.async { done(self.writer == nil ? self.applyPace(want) : self.paceNow()) }
    }

    private func paceNow() -> Double {
        let t = device.map { CMTimeGetSeconds($0.activeVideoMinFrameDuration) } ?? 0
        return t > 0 ? 1 / t : chosen.fps
    }

    // queue の中
    private func applyPace(_ want: Double) -> Double {
        let now = paceNow()
        guard let d = device, let range = d.activeFormat.videoSupportedFrameRateRanges.max(by: { $0.maxFrameRate < $1.maxFrameRate }) else { return now }
        let fps = max(range.minFrameRate, min(want, chosen.fps))
        if abs(fps - now) < 0.5 { return now }
        do { try d.lockForConfiguration() } catch { return now }
        let t = CMTime(value: 1000, timescale: CMTimeScale(fps * 1000))
        // いつも 最小 ≦ 最大 になる順番で
        if fps < now {
            capShutter(d)
            d.activeVideoMaxFrameDuration = t
            d.activeVideoMinFrameDuration = t
        } else {
            d.activeVideoMinFrameDuration = t
            d.activeVideoMaxFrameDuration = t
        }
        d.unlockForConfiguration()
        return fps
    }

    /// 録画を始める（前の録画が残っていれば捨てる）。最初のフレームの時刻から書く。turn: 見るときに時計回りに何回（× 90°）回すか（縦持ちは 1）
    func recStart(bitrate: Int, turn: Int = 1) throws {
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("cubevision-native-\(Int(Date().timeIntervalSince1970 * 1000)).mov")
        let w = try AVAssetWriter(outputURL: u, fileType: .mov)
        let i = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: Int(chosen.width),
            AVVideoHeightKey: Int(chosen.height),
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: bitrate, AVVideoExpectedSourceFrameRateKey: Int(chosen.fps)],
        ])
        i.expectsMediaDataInRealTime = true
        i.transform = CGAffineTransform(rotationAngle: .pi / 2 * CGFloat(turn)) // 持ち方に合わせて（見るときに正しい向きになる。フレームそのものはセンサーの向きのまま）
        guard w.canAdd(i) else { throw NSError(domain: "camera", code: 5, userInfo: [NSLocalizedDescriptionKey: "録画を用意できません"]) }
        w.add(i)
        queue.sync {
            _ = self.applyPace(self.chosen.fps) // 休ませたままなら、撮る fps に戻してから
            if let old = self.recUrl, !self.recStarted { try? FileManager.default.removeItem(at: old) }
            self.writer = w
            self.input = i
            self.recUrl = u
            self.recStarted = false
            self.recFirst = -1
            self.recCaptured = 0
            self.written = 0
            self.notReady = 0
            self.recDrops = [:]
            self.recThermal = NativeCamera.thermalName()
            self.recLooks = []
            let rd = FrameServer.shared.reader
            self.recLoad = (CACurrentMediaTime(), NativeCamera.cpuSeconds(), rd, rd?.work() ?? (0, 0, 0))
        }
        DispatchQueue.main.async {
            let d = UIDevice.current
            d.isBatteryMonitoringEnabled = true
            let charging = d.batteryState == .charging || d.batteryState == .full
            let level = (Double(d.batteryLevel) * 100).rounded() / 100
            self.queue.async { self.recBattery = ["charging": charging, "level": level] }
        }
    }

    /// このアプリが使った CPU の秒数（全部のコアの合計。WebView の JS は別のプロセスなので入らない）
    static func cpuSeconds() -> Double {
        var u = rusage()
        guard getrusage(RUSAGE_SELF, &u) == 0 else { return 0 }
        return Double(u.ru_utime.tv_sec + u.ru_stime.tv_sec) + Double(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1e6
    }

    /// 録画を始めてからの重さ（熱の原因を記録から分けるため）: cores = アプリが使ったコアの数・readMs = 読んだ 1 枚の検出と当てはめの平均（ms）・
    /// battery = 録画を始めたとき、充電中か・残り（0〜1）
    private func load() -> [String: Any] {
        let r2 = { (x: Double) -> Double in (x * 100).rounded() / 100 }
        var out: [String: Any] = [:]
        let secs = CACurrentMediaTime() - recLoad.at
        if secs > 0 { out["cores"] = r2((NativeCamera.cpuSeconds() - recLoad.cpu) / secs) }
        if let rd = recLoad.reader {
            let w = rd.work()
            let n = w.frames - recLoad.work.frames
            if n > 0 { out["readMs"] = ["frames": Double(n), "detect": r2((w.detect - recLoad.work.detect) / Double(n)), "fit": r2((w.fit - recLoad.work.fit) / Double(n))] }
        }
        if !recBattery.isEmpty { out["battery"] = recBattery }
        recLoad.reader = nil
        return out
    }

    /// 本体の熱の具合（ProcessInfo.thermalState）
    static func thermalName() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "?"
        }
    }

    /// 録画を止めて { path, first, last（撮影時刻の秒）, captured, written, notReady, bytes, … } を返す。drops: カメラが捨てた枚数（late = 受け取りが
    /// 遅れた・buffers = 前のフレームを持ちすぎて置き場がない）、thermal: 始めと終わりの熱、load: 重さ、lowPower: 低電力モード、shutter（秒）・iso: 止めたとき
    func recStop(completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            guard let w = self.writer, let i = self.input else { return completion([:]) }
            self.writer = nil
            self.input = nil
            var r: [String: Any] = [
                "first": self.recFirst, "last": self.recLast, "captured": self.recCaptured, "written": self.written, "notReady": self.notReady,
                "width": self.chosen.width, "height": self.chosen.height, "fps": self.chosen.fps,
            ]
            r["drops"] = self.recDrops
            r["thermal"] = [self.recThermal, NativeCamera.thermalName()]
            r["lowPower"] = ProcessInfo.processInfo.isLowPowerModeEnabled
            r["load"] = self.load()
            if let d = self.device {
                r["shutter"] = CMTimeGetSeconds(d.exposureDuration)
                r["iso"] = Double(d.iso)
                r["lensPosition"] = Double(d.lensPosition)
                r["look"] = self.lookNow(d)
            }
            r["looks"] = self.recLooks
            if let k = self.intrinsic { r["intrinsics"] = ["fx": k.fx, "cx": k.cx, "cy": k.cy] }
            guard self.recStarted, let u = self.recUrl else { return completion(r) }
            i.markAsFinished()
            w.finishWriting {
                r["recorded"] = w.status == .completed
                r["path"] = u.absoluteString
                r["bytes"] = (try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int) ?? 0
                completion(r)
            }
        }
    }

    func stop(completion: @escaping ([String: Any]) -> Void) {
        recStop { rec in
            self.queue.async {
                if let d = self.device, (try? d.lockForConfiguration()) != nil {
                    NativeCamera.setTorch(d, 0)
                    d.unlockForConfiguration()
                }
                self.session.stopRunning()
                #if targetEnvironment(simulator)
                self.fake.stop()
                #endif
                FrameServer.shared.clear()
                var r = rec
                r["frames"] = self.seq
                r["dropped"] = self.dropped
                r["served"] = FrameServer.shared.served
                r["requests"] = FrameServer.shared.requestCounts()
                r["seconds"] = self.firstPts < 0 ? 0 : self.lastPts - self.firstPts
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
        if wantIntrinsic, let data = CMGetAttachment(sample, key: kCMSampleBufferAttachmentKey_CameraIntrinsicMatrix, attachmentModeOut: nil) as? Data,
           data.count >= MemoryLayout<matrix_float3x3>.size {
            let k = data.withUnsafeBytes { $0.loadUnaligned(as: matrix_float3x3.self) }
            intrinsic = (Double(k.columns.0.x), Double(k.columns.2.x), Double(k.columns.2.y))
        }
        if let w = writer, let i = input {
            if !recStarted {
                w.startWriting()
                w.startSession(atSourceTime: pts)
                recStarted = true
                recFirst = t
            }
            recLast = t
            recCaptured += 1
            logLook(t - recFirst)
            if i.isReadyForMoreMediaData, i.append(sample) { written += 1 } else { notReady += 1 }
        }
        if let buf = CMSampleBufferGetImageBuffer(sample) { got(buf, t, seq) }
    }

    private func got(_ buf: CVPixelBuffer, _ t: Double, _ n: Int? = nil) {
        if n == nil { seq += 1 }
        frameHook?(buf, t)
        FrameServer.shared.publish(buf, seq: n ?? seq, pts: t)
        CameraPreview.shared.offer(buf, t)
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        dropped += 1
        guard writer != nil else { return }
        let why = CMGetAttachment(sample, key: kCMSampleBufferAttachmentKey_DroppedFrameReason, attachmentModeOut: nil) as? String
        let name = why == (kCMSampleBufferDroppedFrameReason_FrameWasLate as String) ? "late"
            : why == (kCMSampleBufferDroppedFrameReason_OutOfBuffers as String) ? "buffers" : "other"
        recDrops[name, default: 0] += 1
    }
}
