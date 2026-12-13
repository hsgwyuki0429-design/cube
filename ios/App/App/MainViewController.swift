// WebView を作るときに、ネイティブのカメラのフレームを JS へ渡す受け口（cvframe://）を足す（native/highfps の FrameServer.swift）
import Capacitor
import HighFpsPlugin
import UIKit
import WebKit

class MainViewController: CAPBridgeViewController {
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let c = super.webViewConfiguration(for: instanceConfiguration)
        c.setURLSchemeHandler(FrameServer.shared, forURLScheme: FrameServer.scheme)
        return c
    }
}
