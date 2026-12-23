// WebView を作るときに、ネイティブのカメラのフレームを JS へ渡す受け口（cvframe://）を足す（native/highfps の FrameServer.swift）。
// 起動の引数に -cvFrameSelfTest があれば、ページが読めた後に JS から受け口を fetch して結果を Documents/frame-selftest.json に書く
// （CI のシミュレーターで確かめる: .github/workflows/ios.yml の simulator。実機の「フレームの受け渡しを測る」と同じ fetch）
import Capacitor
import HighFpsPlugin
import UIKit
import WebKit

class MainViewController: CAPBridgeViewController {
    private var selfTested = false

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let c = super.webViewConfiguration(for: instanceConfiguration)
        c.setURLSchemeHandler(FrameServer.shared, forURLScheme: FrameServer.scheme)
        return c
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        let args = ProcessInfo.processInfo.arguments
        NSLog("CVVC capacitorDidLoad args=%@", args.joined(separator: " "))
        if !selfTested, args.contains("-cvFakeCamera") {
            selfTested = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self.previewSelfTest(tries: 10) }
        }
        if !selfTested, args.contains("-cvFrameSelfTest") {
            selfTested = true
            note("start \(args)")
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { self.frameSelfTest(tries: 10) }
        }
    }

    // 偽のカメラ（FakeCamera.swift）で、映像を直接映す道を画面まで通す（起動の引数 -cvFakeCamera）。様子を Documents/preview-selftest.json に書き、
    // 見た目はワークフローが画面を撮って確かめる
    private func previewSelfTest(tries: Int) {
        guard let web = webView, !web.isLoading || tries <= 0 else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.previewSelfTest(tries: tries - 1) }
            return
        }
        let js = """
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const KEY = "cubevision.settings.v1";
        const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
        const c = window.__cubevision;
        if (s.facingMode !== "environment") {
          localStorage.setItem(KEY, JSON.stringify({ ...s, facingMode: "environment", cameraId: "" }));
          setTimeout(() => location.reload(), 50);
          return JSON.stringify({ reload: true });
        }
        if (c.store.get().camera !== "on") void c.startCamera();
        for (let i = 0; i < 60 && !c.preview; i++) await sleep(500);
        await sleep(4000);
        c.camera.video.style.opacity = "0"; // 下に敷いた JS の映像を隠す: 写真に出るのは直接映した方だけ
        await sleep(1000);
        const el = document.querySelector(".native-cam");
        const r = el?.getBoundingClientRect();
        const st = c.store.get();
        return JSON.stringify({ preview: c.preview, camera: st.camera, error: st.cameraError, label: st.cameraInfo?.label, dpr: devicePixelRatio, screen: [innerWidth, innerHeight],
          rect: r ? [r.left, r.top, r.width, r.height] : null, clip: (() => { const b = document.querySelector(".pl-cam")?.getBoundingClientRect(); return b ? [b.left, b.top, b.width, b.height] : null; })(),
          host: c.native?.hostNow(), rows: c.perf.rows.slice(-3) });
        """
        web.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { result in
            var text = "{}"
            switch result {
            case let .success(v): text = (v as? String) ?? "{}"
            case let .failure(e): self.note("preview js error \(e)")
            }
            self.note(text)
            if text.contains("\"reload\"") {
                DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self.previewSelfTest(tries: 10) }
                return
            }
            let u = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("preview-selftest.json")
            try? text.data(using: .utf8)?.write(to: u)
        }
    }

    private func note(_ text: String) {
        NSLog("CVSELFTEST %@", text)
        let u = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("frame-selftest.log")
        let line = Data((text + "\n").utf8)
        if let h = try? FileHandle(forWritingTo: u) {
            h.seekToEndOfFile()
            h.write(line)
            h.closeFile()
        } else {
            try? line.write(to: u)
        }
    }

    private func frameSelfTest(tries: Int) {
        note("try \(tries) web=\(webView != nil) loading=\(webView?.isLoading ?? true) url=\(webView?.url?.absoluteString ?? "-")")
        guard let web = webView, !web.isLoading || tries <= 0 else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.frameSelfTest(tries: tries - 1) }
            return
        }
        let loop = LoopbackServer.shared.start()
        note("loopback port=\(loop.port) error=\(loop.error ?? "-")")
        FrameServer.shared.publishTestFrame()
        let js = """
        const urls = ["cvframe://f/latest?after=-1", "cvframe://localhost/latest?after=-1", "cvframe://localhost/latest?after=5"];
        if (port) urls.push("http://127.0.0.1:" + port + "/latest?after=-1");
        const out = { origin: location.origin, secure: window.isSecureContext, port, loopError, results: [] };
        for (const u of urls) {
          for (const cache of ["default", "no-store"]) {
            const a = performance.now();
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 4000);
            try {
              const r = await fetch(u, { cache, signal: ac.signal });
              const b = await r.arrayBuffer();
              out.results.push({ url: u, cache, status: r.status, bytes: b.byteLength, seq: r.headers.get("X-Seq"), width: r.headers.get("X-Width"), ms: performance.now() - a });
            } catch (e) {
              out.results.push({ url: u, cache, error: String(e), ms: performance.now() - a });
            } finally {
              clearTimeout(timer);
            }
          }
        }
        return JSON.stringify(out);
        """
        let args: [String: Any] = ["port": loop.port, "loopError": loop.error ?? ""]
        note("js start")
        web.callAsyncJavaScript(js, arguments: args, in: nil, in: .page) { result in
            self.note("js done")
            var text: String
            switch result {
            case let .success(v): text = (v as? String) ?? "{\"jsError\":\"not a string\"}"
            case let .failure(e): text = "{\"jsError\":\"\(String(describing: e).replacingOccurrences(of: "\"", with: "'"))\"}"
            }
            if let counts = try? JSONSerialization.data(withJSONObject: FrameServer.shared.requestCounts()),
               let c = String(data: counts, encoding: .utf8), text.hasSuffix("}") {
                text = String(text.dropLast()) + ",\"nativeRequests\":" + c + "}"
            }
            let u = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("frame-selftest.json")
            try? text.data(using: .utf8)?.write(to: u)
            self.note(text)
        }
    }
}
