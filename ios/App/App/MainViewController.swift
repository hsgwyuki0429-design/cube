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

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !selfTested, ProcessInfo.processInfo.arguments.contains("-cvFrameSelfTest") {
            selfTested = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self.frameSelfTest(tries: 10) }
        }
    }

    private func frameSelfTest(tries: Int) {
        guard let web = webView, !web.isLoading || tries <= 0 else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.frameSelfTest(tries: tries - 1) }
            return
        }
        let loop = LoopbackServer.shared.start()
        FrameServer.shared.publishTestFrame()
        let js = """
        const urls = ["cvframe://f/latest?after=-1", "cvframe://localhost/latest?after=-1", "cvframe://localhost/latest?after=5"];
        if (port) urls.push("http://127.0.0.1:" + port + "/latest?after=-1");
        const out = { origin: location.origin, secure: window.isSecureContext, port, loopError, results: [] };
        for (const u of urls) {
          for (const cache of ["default", "no-store"]) {
            const a = performance.now();
            try {
              const r = await fetch(u, { cache });
              const b = await r.arrayBuffer();
              out.results.push({ url: u, cache, status: r.status, bytes: b.byteLength, seq: r.headers.get("X-Seq"), width: r.headers.get("X-Width"), ms: performance.now() - a });
            } catch (e) {
              out.results.push({ url: u, cache, error: String(e), ms: performance.now() - a });
            }
          }
        }
        return JSON.stringify(out);
        """
        let args: [String: Any] = ["port": loop.port, "loopError": loop.error ?? ""]
        web.callAsyncJavaScript(js, arguments: args, in: nil, in: .page) { result in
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
            print("CVSELFTEST " + text)
        }
    }
}
