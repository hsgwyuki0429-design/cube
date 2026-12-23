// CubeVision のネイティブ版だけ: 開発用の書き出しを iPhone からワンタップで GitHub のリリースに送る（src/native/upload.ts・docs/native.md）。
// - 鍵（GitHub の細かい権限のトークン）は端末のキーチェーンに入れる（secretSet・secretGet）
// - 大きなファイル（240fps の録画）は WebView を通さず、ファイルのまま URLSession で送る（upload）。JS の Blob は fileAppend で一時ファイルに書く
// - API の JSON（リリースを探す・作る）も URLSession で（request）
import Capacitor
import Foundation
import Security

@objc(UploadPlugin)
public class UploadPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UploadPlugin"
    public let jsName = "Upload"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "secretSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secretGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fileAppend", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "upload", returnType: CAPPluginReturnPromise),
    ]

    private static let service = "cubevision.upload"

    // ---- キーチェーン ----

    @objc func secretSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key が要る") }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: key]
        SecItemDelete(base as CFDictionary)
        guard let value = call.getString("value"), !value.isEmpty else { return call.resolve() }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let st = SecItemAdd(add as CFDictionary, nil)
        if st == errSecSuccess { call.resolve() } else { call.reject("キーチェーンに入れられませんでした（\(st)）") }
    }

    @objc func secretGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key が要る") }
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: key,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        let st = SecItemCopyMatching(q as CFDictionary, &out)
        if st == errSecSuccess, let d = out as? Data, let s = String(data: d, encoding: .utf8) { call.resolve(["value": s]) } else { call.resolve([:]) }
    }

    // ---- 一時ファイル ----

    /// name の一時ファイルに base64 を足す（reset で空から）。パスを返す
    @objc func fileAppend(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), !name.contains("/"), let b64 = call.getString("base64"), let data = Data(base64Encoded: b64) else {
            return call.reject("name・base64 が要る")
        }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("upload-\(name)")
        do {
            if call.getBool("reset") ?? false || !FileManager.default.fileExists(atPath: u.path) {
                try data.write(to: u)
            } else {
                let h = try FileHandle(forWritingTo: u)
                defer { try? h.close() }
                try h.seekToEnd()
                try h.write(contentsOf: data)
            }
            call.resolve(["path": u.absoluteString])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    // ---- 送る ----

    private func headers(_ req: inout URLRequest, token: String) {
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        req.setValue("CubeVision", forHTTPHeaderField: "User-Agent")
    }

    /// JSON の API（GET・POST）。{ status, body（文字列） }
    @objc func request(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s), let token = call.getString("token") else { return call.reject("url・token が要る") }
        var req = URLRequest(url: url)
        req.httpMethod = call.getString("method") ?? "GET"
        headers(&req, token: token)
        if let body = call.getString("body") {
            req.httpBody = Data(body.utf8)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        URLSession.shared.dataTask(with: req) { data, res, err in
            if let err { return call.reject(err.localizedDescription) }
            call.resolve(["status": (res as? HTTPURLResponse)?.statusCode ?? 0, "body": data.flatMap { String(data: $0, encoding: .utf8) } ?? ""])
        }.resume()
    }

    /// ファイル（path は file:// の URL かパス）をそのまま POST する。wifiOnly: モバイル通信では送らない。{ status, body }
    @objc func upload(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s), let token = call.getString("token"), let p = call.getString("path") else {
            return call.reject("url・token・path が要る")
        }
        let file = p.hasPrefix("file://") ? URL(string: p)! : URL(fileURLWithPath: p)
        guard FileManager.default.fileExists(atPath: file.path) else { return call.reject("ファイルがありません: \(file.path)") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 600
        headers(&req, token: token)
        req.setValue(call.getString("contentType") ?? "application/octet-stream", forHTTPHeaderField: "Content-Type")
        // 自動で送るときは、モバイル通信・テザリングを使わない（つながらなければ失敗し、JS が後で送り直す）
        if call.getBool("wifiOnly") ?? false { req.allowsExpensiveNetworkAccess = false }
        URLSession.shared.uploadTask(with: req, fromFile: file) { data, res, err in
            if let err { return call.reject(err.localizedDescription) }
            call.resolve(["status": (res as? HTTPURLResponse)?.statusCode ?? 0, "body": data.flatMap { String(data: $0, encoding: .utf8) } ?? ""])
        }.resume()
    }
}
