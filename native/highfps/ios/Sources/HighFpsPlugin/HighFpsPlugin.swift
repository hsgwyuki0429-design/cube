// CubeVision のネイティブ版だけ: 背面カメラを高い fps（120・240）で撮って .mov にする（docs/native.md）。
// ブラウザ（WKWebView の getUserMedia）は 60fps までなので、ここだけ AVCaptureSession で撮る。撮った動画は
// 時刻が実際の時間のまま（スロー再生にしない）で、写真に保存し、パスを JS に返す（本体の「動画を解析」に渡す）。
import AVFoundation
import Capacitor
import Foundation
import Photos
import UIKit

@objc(HighFpsPlugin)
public class HighFpsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HighFpsPlugin"
    public let jsName = "HighFps"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "formats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "record", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probeStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probeStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "camStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "camStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "camPace", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "camLook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewAttach", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewDetach", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keptFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pruneKept", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "frameServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detectBench", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readStop", returnType: CAPPluginReturnPromise),
    ]
    /// ネイティブのカメラ（1 つだけ）。cvframe:// でフレームを出す（FrameServer.swift）
    private var camera: NativeCamera?

    private func startCamera(_ call: CAPPluginCall, then: @escaping (NativeCamera) -> Void) {
        let fps = call.getDouble("fps") ?? 240
        let minWidth = Int32(call.getInt("minWidth") ?? 1280)
        let zoom = call.getDouble("zoom") ?? 1
        let ask = { (then: @escaping (Bool) -> Void) in
            #if targetEnvironment(simulator)
            if FakeCamera.wanted { return then(true) }
            #endif
            AVCaptureDevice.requestAccess(for: .video, completionHandler: then)
        }
        ask { ok in
            guard ok else { return call.reject("カメラの使用が許可されていません（設定 → CubeVision → カメラ）") }
            let old = self.camera
            self.camera = nil
            let go = {
                let c = NativeCamera()
                do {
                    try c.start(fps: fps, minWidth: minWidth, zoom: zoom)
                    self.camera = c
                    then(c)
                } catch {
                    call.reject(error.localizedDescription)
                }
            }
            if let old { old.stop { _ in go() } } else { go() }
        }
    }

    /// つなぎの試し: カメラを動かしてすぐ録画も始める（record: false なら録画なし）
    @objc func probeStart(_ call: CAPPluginCall) {
        startCamera(call) { c in
            if call.getBool("record") ?? true {
                do { try c.recStart(bitrate: 40_000_000) } catch { return call.reject(error.localizedDescription) }
            }
            call.resolve(["width": c.chosen.width, "height": c.chosen.height, "fps": c.chosen.fps])
        }
    }

    @objc func probeStop(_ call: CAPPluginCall) {
        guard let c = camera else { return call.resolve([:]) }
        camera = nil
        c.stop { r in
            if let s = r["path"] as? String, let u = URL(string: s) { try? FileManager.default.removeItem(at: u) } // 試しの録画は残さない
            var out = r
            out["captured"] = r["frames"]
            call.resolve(out)
        }
    }

    /// アプリのカメラとして動かす（録画は recStart〜recStop）
    @objc func camStart(_ call: CAPPluginCall) {
        startCamera(call) { c in
            call.resolve(["width": c.chosen.width, "height": c.chosen.height, "fps": c.chosen.fps, "lens": c.lensInfo])
        }
    }

    @objc func camStop(_ call: CAPPluginCall) {
        guard let c = camera else { return call.resolve([:]) }
        camera = nil
        c.stop { r in
            if let s = r["path"] as? String, let u = URL(string: s) { try? FileManager.default.removeItem(at: u) }
            call.resolve(r)
        }
    }

    /// 撮る速さと、読むかどうか・四角ありの当てはめもするか（fps・read・motion）を変える。ソルブの記録を取っていない間は休ませて熱を減らす。今の fps と熱を返す
    @objc func camPace(_ call: CAPPluginCall) {
        guard let c = camera else { return call.resolve([:]) }
        let read = call.getBool("read") ?? true
        if !read { FrameServer.shared.reader?.rest(true) }
        FrameServer.shared.reader?.skipMotion(!(call.getBool("motion") ?? true))
        c.setPace(call.getDouble("fps") ?? 240) { fps in
            if read { FrameServer.shared.reader?.rest(false) }
            call.resolve(["fps": fps, "thermal": NativeCamera.thermalName()])
        }
    }

    /// 撮り方（シャッターの上限・明るさの目標・ライト）を変える。今の値を返す
    @objc func camLook(_ call: CAPPluginCall) {
        guard let c = camera else { return call.resolve([:]) }
        c.setLook(maxShutter: call.getDouble("maxShutter") ?? 0, bias: call.getDouble("bias") ?? 0, torch: call.getDouble("torch") ?? 0) { r in call.resolve(r) }
    }

    /// カメラの映像を、ページの印（.native-cam。width × height）の中に直接映す（CameraPreview.swift）。印が見つからなければ ok: false
    @objc func previewAttach(_ call: CAPPluginCall) {
        let w = call.getDouble("width") ?? 0, h = call.getDouble("height") ?? 0
        let turn = call.getInt("turn") ?? 1
        let delay = (call.getDouble("delayMs") ?? 80) / 1000
        DispatchQueue.main.async {
            guard self.camera != nil, w > 1, h > 1, let web = self.bridge?.webView else { return call.resolve(["ok": false]) }
            let ok = CameraPreview.shared.attach(in: web, width: w, height: h, turn: turn, delay: delay)
            call.resolve(["ok": ok, "shown": CameraPreview.shared.shown, "thermal": NativeCamera.thermalName()])
        }
    }

    @objc func previewDetach(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            CameraPreview.shared.detach()
            call.resolve([:])
        }
    }

    @objc func recStart(_ call: CAPPluginCall) {
        guard let c = camera else { return call.reject("カメラが動いていません") }
        do {
            try c.recStart(bitrate: call.getInt("bitrate") ?? 24_000_000, turn: call.getInt("turn") ?? 1)
            call.resolve([:])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func recStop(_ call: CAPPluginCall) {
        guard let c = camera else { return call.resolve([:]) }
        c.recStop { r in call.resolve(r) }
    }

    /// 全部 Swift で読む（NativeReader.swift）: 動いているカメラの全フレームを検出してキューブ当てはめに通し、cvframe://localhost/reads で出す。
    /// threads: 検出を並べる数（既定 2）・maxInflight: 検出の途中に置けるフレーム（既定 6。超えたら読まずに数える）・focal: 焦点距離（画素。既定は画角から。0.5・2 倍では iPhone が 1 枚ごとに付ける値から）・
    /// quads: ID の読めない四角も当てはめに渡す（既定 false）
    @objc func readStart(_ call: CAPPluginCall) {
        guard let c = camera else { return call.reject("カメラが動いていません") }
        let w = Double(c.chosen.width)
        let fov = c.fov > 1 ? c.fov : 70
        let byFov = (w / 2) / tan(fov * .pi / 360)
        // iPhone の付ける値が画角からの値と大きく違えば、別の大きさの画像の値かもしれないので使わない
        let given = c.intrinsics.map { $0.fx }.flatMap { $0 > byFov * 0.8 && $0 < byFov * 1.25 ? $0 : nil }
        let focal = call.getDouble("focal") ?? given ?? byFov
        // JS の数は整数のことも小数のこともある
        let placement = (call.getArray("placement") as [Any]?)?.compactMap { ($0 as? NSNumber)?.doubleValue }
        let r = NativeReader(focal: focal, threads: call.getInt("threads") ?? 2, maxInflight: call.getInt("maxInflight") ?? 6, quads: call.getBool("quads") ?? false, markerScale: call.getDouble("markerScale") ?? 1, blueBody: call.getBool("blueBody") ?? false, bare: call.getString("bare"), placement: placement, learn: call.getBool("learn") ?? false)
        FrameServer.shared.reader = r
        c.frameHook = { buf, t in r.offer(buf, t) }
        var out: [String: Any] = ["focal": focal, "fov": fov, "focalByFov": byFov, "width": c.chosen.height, "height": c.chosen.width, "fps": c.chosen.fps]
        if let k = c.intrinsics { out["intrinsics"] = ["fx": k.fx, "cx": k.cx, "cy": k.cy] }
        call.resolve(out)
    }

    /// 読むのをやめ、読みかけを読み終えてから様子を返す（読んだフレームは次の readStart まで /reads で受け取れる）
    @objc func readStop(_ call: CAPPluginCall) {
        guard let r = FrameServer.shared.reader else { return call.resolve([:]) }
        camera?.frameHook = nil
        r.finish { stats in call.resolve(stats) }
    }

    /// Swift のマーカーの検出を撮ったフレームに通して測る（DetectBench.swift）: fps・seconds・mode（live / full）・record（録画も）。
    /// 測り終えたらカメラを止める（アプリのカメラは JS がつなぎ直す）
    @objc func detectBench(_ call: CAPPluginCall) {
        let seconds = call.getDouble("seconds") ?? 8
        let bench = DetectBench(mode: call.getString("mode") ?? "live")
        startCamera(call) { c in
            if call.getBool("record") ?? false {
                do { try c.recStart(bitrate: 24_000_000) } catch { return call.reject(error.localizedDescription) }
            }
            c.frameHook = { buf, t in bench.offer(buf, t) }
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
                c.frameHook = nil
                bench.result { r in
                    guard self.camera === c else { return call.resolve(r) }
                    self.camera = nil
                    c.stop { cam in
                        if let s = cam["path"] as? String, let u = URL(string: s) { try? FileManager.default.removeItem(at: u) }
                        var out = r
                        out["camera"] = ["width": c.chosen.width, "height": c.chosen.height, "fps": c.chosen.fps, "captured": cam["frames"] ?? 0, "dropped": cam["dropped"] ?? 0, "seconds": cam["seconds"] ?? 0] as [String: Any]
                        call.resolve(out)
                    }
                }
            }
        }
    }

    /// 2 つ目の受け口（127.0.0.1 の HTTP。LoopbackServer.swift）を始めてポートを返す（だめなら port 0 と理由）
    @objc func frameServer(_ call: CAPPluginCall) {
        let r = LoopbackServer.shared.start()
        var out: [String: Any] = ["port": r.port]
        if let e = r.error { out["error"] = e }
        call.resolve(out)
    }

    /// 書き出しの後に一時ファイルを消す
    @objc func removeFile(_ call: CAPPluginCall) {
        if let s = call.getString("path"), let u = URL(string: s), u.isFileURL, u.path.hasPrefix(FileManager.default.temporaryDirectory.path) {
            try? FileManager.default.removeItem(at: u)
        }
        call.resolve([:])
    }

    /// 「動画と比べる」で見る録画の置き場所（src/app/clips.ts）。iCloud のバックアップには入れない
    private func keptDir() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = base.appendingPathComponent("clips", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var v = URLResourceValues()
        v.isExcludedFromBackup = true
        try dir.setResourceValues(v)
        return dir
    }

    /// 名前だけ（フォルダをまたがない）
    private func keptURL(_ name: String?) throws -> URL? {
        guard let name = name, !name.isEmpty, name == (name as NSString).lastPathComponent, !name.hasPrefix(".") else { return nil }
        return try keptDir().appendingPathComponent(name)
    }

    /// 一時ファイルの録画を残す。ハードリンクなので写さない（元の一時ファイルは今までどおり消してよい）
    @objc func keepFile(_ call: CAPPluginCall) {
        do {
            guard let s = call.getString("path"), let from = URL(string: s), from.isFileURL,
                  from.path.hasPrefix(FileManager.default.temporaryDirectory.path), let to = try keptURL(call.getString("name")) else {
                return call.reject("残すファイルがありません")
            }
            try? FileManager.default.removeItem(at: to)
            do { try FileManager.default.linkItem(at: from, to: to) } catch { try FileManager.default.copyItem(at: from, to: to) }
            call.resolve([:])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    /// 残した録画の今のパス（なければ空）
    @objc func keptFile(_ call: CAPPluginCall) {
        let u = (try? keptURL(call.getString("name"))) ?? nil
        call.resolve(["path": u.map { FileManager.default.fileExists(atPath: $0.path) ? $0.absoluteString : "" } ?? ""])
    }

    @objc func pruneKept(_ call: CAPPluginCall) {
        let keep = Set((call.getArray("keep") ?? []).compactMap { $0 as? String })
        if let dir = try? keptDir(), let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
            for f in files where !keep.contains(f.lastPathComponent) { try? FileManager.default.removeItem(at: f) }
        }
        call.resolve([:])
    }

    /// 背面カメラの形式ごとの最大 fps（大きさごとにいちばん高いもの）
    @objc func formats(_ call: CAPPluginCall) {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            call.reject("背面カメラがありません")
            return
        }
        var best: [String: (Int32, Int32, Double)] = [:]
        for f in device.formats {
            let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            let maxFps = f.videoSupportedFrameRateRanges.map { $0.maxFrameRate }.max() ?? 0
            let key = "\(d.width)x\(d.height)"
            if (best[key]?.2 ?? 0) < maxFps { best[key] = (d.width, d.height, maxFps) }
        }
        let list = best.values.sorted { $0.0 * $0.1 < $1.0 * $1.1 }.map { ["width": $0.0, "height": $0.1, "maxFps": $0.2] }
        call.resolve(["formats": list, "device": UIDevice.current.model, "system": UIDevice.current.systemVersion])
    }

    /// 撮る画面を出す。止めたら写真に保存して { path, fps, width, height, savedToPhotos, seconds } を返す。やめたら reject（"cancelled"）
    @objc func record(_ call: CAPPluginCall) {
        let fps = call.getDouble("fps") ?? 240
        let minWidth = Int32(call.getInt("minWidth") ?? 1280)
        DispatchQueue.main.async {
            AVCaptureDevice.requestAccess(for: .video) { ok in
                DispatchQueue.main.async {
                    guard ok else {
                        call.reject("カメラの使用が許可されていません（設定 → CubeVision → カメラ）")
                        return
                    }
                    let vc = HighFpsRecorderController(fps: fps, minWidth: minWidth) { result in
                        switch result {
                        case .success(let r): call.resolve(r)
                        case .failure(let e): call.reject(e.localizedDescription, (e as NSError).domain == "cancel" ? "cancelled" : nil)
                        }
                    }
                    vc.modalPresentationStyle = .fullScreen
                    self.bridge?.viewController?.present(vc, animated: true)
                }
            }
        }
    }
}

final class HighFpsRecorderController: UIViewController, AVCaptureFileOutputRecordingDelegate {
    private let wantFps: Double
    private let minWidth: Int32
    private let done: (Result<[String: Any], Error>) -> Void
    private let session = AVCaptureSession()
    private let output = AVCaptureMovieFileOutput()
    private var preview: AVCaptureVideoPreviewLayer?
    private let info = UILabel()
    private let recordButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)
    private var chosen: (width: Int32, height: Int32, fps: Double) = (0, 0, 0)
    private var startedAt: Date?
    private var finished = false
    private let queue = DispatchQueue(label: "cubevision.highfps")

    init(fps: Double, minWidth: Int32, done: @escaping (Result<[String: Any], Error>) -> Void) {
        self.wantFps = fps
        self.minWidth = minWidth
        self.done = done
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) は使わない") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspect
        view.layer.addSublayer(layer)
        preview = layer

        info.textColor = .white
        info.font = .monospacedDigitSystemFont(ofSize: 15, weight: .medium)
        info.numberOfLines = 0
        info.text = "カメラを準備しています…"
        recordButton.setTitle("録画", for: .normal)
        recordButton.titleLabel?.font = .systemFont(ofSize: 22, weight: .bold)
        recordButton.tintColor = .white
        recordButton.backgroundColor = UIColor.systemRed
        recordButton.layer.cornerRadius = 36
        recordButton.addTarget(self, action: #selector(toggle), for: .touchUpInside)
        recordButton.isEnabled = false
        closeButton.setTitle("やめる", for: .normal)
        closeButton.tintColor = .white
        closeButton.titleLabel?.font = .systemFont(ofSize: 17)
        closeButton.addTarget(self, action: #selector(cancel), for: .touchUpInside)
        for v in [info, recordButton, closeButton] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            info.topAnchor.constraint(equalTo: g.topAnchor, constant: 12),
            info.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
            info.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -16),
            recordButton.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -24),
            recordButton.centerXAnchor.constraint(equalTo: g.centerXAnchor),
            recordButton.widthAnchor.constraint(equalToConstant: 120),
            recordButton.heightAnchor.constraint(equalToConstant: 72),
            closeButton.centerYAnchor.constraint(equalTo: recordButton.centerYAnchor),
            closeButton.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
        ])
        queue.async { self.configure() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }

    private func fail(_ message: String) {
        DispatchQueue.main.async {
            self.info.text = message
            self.recordButton.isEnabled = false
        }
    }

    /// 背面の広角カメラで、wantFps 以上が出る形式のうち、幅が minWidth 以上でいちばん小さいもの（同じなら fps の高いもの）を選ぶ。
    /// wantFps が出る形式がなければ、いちばん fps の高い形式
    private func configure() {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            return fail("背面カメラがありません")
        }
        func maxFps(_ f: AVCaptureDevice.Format) -> Double { f.videoSupportedFrameRateRanges.map { $0.maxFrameRate }.max() ?? 0 }
        func dims(_ f: AVCaptureDevice.Format) -> CMVideoDimensions { CMVideoFormatDescriptionGetDimensions(f.formatDescription) }
        let wide = device.formats.filter { dims($0).width >= minWidth }
        let fast = wide.filter { maxFps($0) >= wantFps - 0.5 }
        let pick: AVCaptureDevice.Format?
        if !fast.isEmpty {
            pick = fast.min { a, b in
                let da = dims(a), db = dims(b)
                if da.width * da.height != db.width * db.height { return da.width * da.height < db.width * db.height }
                return maxFps(a) > maxFps(b)
            }
        } else {
            pick = wide.max { maxFps($0) < maxFps($1) }
        }
        guard let format = pick else { return fail("使える形式がありません") }
        let fps = min(wantFps, maxFps(format))

        session.beginConfiguration()
        session.sessionPreset = .inputPriority // activeFormat をそのまま使う
        do {
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else { session.commitConfiguration(); return fail("カメラをつなげません") }
            session.addInput(input)
        } catch {
            session.commitConfiguration()
            return fail("カメラをつなげません: \(error.localizedDescription)")
        }
        guard session.canAddOutput(output) else { session.commitConfiguration(); return fail("録画を用意できません") }
        session.addOutput(output)
        do {
            try device.lockForConfiguration()
            device.activeFormat = format
            let d = CMTime(value: 1000, timescale: CMTimeScale(fps * 1000))
            device.activeVideoMinFrameDuration = d
            device.activeVideoMaxFrameDuration = d
            if device.isFocusModeSupported(.continuousAutoFocus) { device.focusMode = .continuousAutoFocus }
            device.unlockForConfiguration()
        } catch {
            session.commitConfiguration()
            return fail("fps を設定できません: \(error.localizedDescription)")
        }
        if let c = output.connection(with: .video) {
            if #available(iOS 17.0, *) {
                if c.isVideoRotationAngleSupported(90) { c.videoRotationAngle = 90 }
            } else if c.isVideoOrientationSupported {
                c.videoOrientation = .portrait
            }
            if c.isVideoStabilizationSupported { c.preferredVideoStabilizationMode = .off } // 手ぶれ補正は時刻と形を変えるので切る
        }
        session.commitConfiguration()
        session.startRunning()
        let dm = dims(format)
        chosen = (dm.width, dm.height, fps)
        DispatchQueue.main.async {
            if #available(iOS 17.0, *), let pc = self.preview?.connection, pc.isVideoRotationAngleSupported(90) { pc.videoRotationAngle = 90 }
            self.info.text = "\(dm.width)×\(dm.height)・\(Int(fps))fps\(fps < self.wantFps - 0.5 ? "（\(Int(self.wantFps))fps は出せない端末）" : "")\n明るい所で撮ってください。暗いと fps が落ちます"
            self.recordButton.isEnabled = true
        }
    }

    @objc private func toggle() {
        if output.isRecording {
            recordButton.isEnabled = false
            info.text = "保存しています…"
            queue.async { self.output.stopRecording() }
            return
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("cubevision-\(Int(chosen.fps))fps-\(Int(Date().timeIntervalSince1970)).mov")
        try? FileManager.default.removeItem(at: url)
        recordButton.setTitle("止める", for: .normal)
        closeButton.isHidden = true
        startedAt = Date()
        queue.async { self.output.startRecording(to: url, recordingDelegate: self) }
    }

    @objc private func cancel() {
        queue.async { self.session.stopRunning() }
        finish(.failure(NSError(domain: "cancel", code: 0, userInfo: [NSLocalizedDescriptionKey: "やめました"])))
    }

    private func finish(_ r: Result<[String: Any], Error>) {
        DispatchQueue.main.async {
            if self.finished { return }
            self.finished = true
            self.dismiss(animated: true) { self.done(r) }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL, from connections: [AVCaptureConnection], error: Error?) {
        session.stopRunning()
        // 止めたとき以外の終わり方（容量など）でも、ファイルができていれば使う
        if let error = error as NSError?, (error.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool) != true {
            return finish(.failure(error))
        }
        let seconds = startedAt.map { Date().timeIntervalSince($0) } ?? 0
        let base: [String: Any] = ["path": url.absoluteString, "fps": chosen.fps, "width": chosen.width, "height": chosen.height, "seconds": seconds]
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                var r = base
                r["savedToPhotos"] = false
                return self.finish(.success(r))
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: url)
            }) { ok, _ in
                var r = base
                r["savedToPhotos"] = ok
                self.finish(.success(r))
            }
        }
    }
}
