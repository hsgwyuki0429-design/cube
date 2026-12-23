// スマホの傾き（重力の向き）を JS に知らせる（src/app/phoneTilt.ts）。新しいソルブの前に、カメラの角度を合わせる画面のため。
// CMDeviceMotion の重力だけを使い、許可はいらない。ソルブ中は JS が止める
import Capacitor
import CoreMotion
import Foundation

@objc(TiltPlugin)
public class TiltPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TiltPlugin"
    public let jsName = "Tilt"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]
    private let motion = CMMotionManager()

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.motion.isDeviceMotionAvailable else { return call.reject("傾きのセンサーがありません") }
            self.motion.deviceMotionUpdateInterval = 1.0 / 30
            self.motion.startDeviceMotionUpdates(to: .main) { [weak self] m, _ in
                guard let g = m?.gravity else { return }
                // 端末の軸で見た重力（下向き・長さ 1）。画面を上にして平らに置くと z = −1
                self?.notifyListeners("tilt", data: ["z": g.z])
            }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.motion.stopDeviceMotionUpdates()
            call.resolve()
        }
    }
}
