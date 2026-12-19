// cvframe://（WKURLSchemeHandler）でフレームを受け取れない端末のための 2 つ目の受け口: 127.0.0.1 だけで待つ小さな HTTP/1.1 サーバー。
// 答えは FrameServer.reply と同じ（GET /latest?after=通し番号、OPTIONS の下見）。接続はつないだまま使う（keep-alive）。
// ループバックだけなので「ローカルネットワーク」の許可は出ない。Info.plist の NSAllowsLocalNetworking で ATS も通す
import Foundation
import Network

public final class LoopbackServer {
    public static let shared = LoopbackServer()
    private let queue = DispatchQueue(label: "cubevision.loopback")
    private let lock = NSLock()
    private var listener: NWListener?
    private var port = 0
    private var lastError: String?

    /// 待ち受けを始めて（始まっていればそのまま）ポートを返す。だめなら port 0 と理由
    public func start() -> (port: Int, error: String?) {
        lock.lock()
        defer { lock.unlock() }
        if listener != nil, port != 0 { return (port, nil) }
        listener?.cancel()
        listener = nil
        port = 0
        do {
            let params = NWParameters.tcp
            params.requiredInterfaceType = .loopback
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
            params.allowLocalEndpointReuse = true
            let l = try NWListener(using: params)
            let ready = DispatchSemaphore(value: 0)
            var failure: String?
            l.stateUpdateHandler = { [weak self] st in
                switch st {
                case .ready:
                    ready.signal()
                case let .failed(e):
                    failure = "\(e)"
                    ready.signal()
                    self?.dropped(l, "\(e)")
                case .cancelled:
                    self?.dropped(l, nil)
                default:
                    break
                }
            }
            l.newConnectionHandler = { [weak self] c in self?.serve(c) }
            l.start(queue: queue)
            if ready.wait(timeout: .now() + 3) == .timedOut { failure = failure ?? "timeout" }
            if let failure {
                l.cancel()
                lastError = failure
                return (0, failure)
            }
            listener = l
            port = Int(l.port?.rawValue ?? 0)
            return (port, port == 0 ? "no port" : nil)
        } catch {
            lastError = "\(error)"
            return (0, lastError)
        }
    }

    private func dropped(_ l: NWListener, _ why: String?) {
        lock.lock()
        if listener === l {
            listener = nil
            port = 0
            if let why { lastError = why }
        }
        lock.unlock()
    }

    private func serve(_ c: NWConnection) {
        c.start(queue: queue)
        read(c, Data())
    }

    private static let headEnd = Data("\r\n\r\n".utf8)

    private func read(_ c: NWConnection, _ pending: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, err in
            guard let self else { return c.cancel() }
            var buf = pending
            if let data { buf.append(data) }
            guard let end = buf.range(of: Self.headEnd) else {
                if done || err != nil || buf.count > 65536 { c.cancel() } else { self.read(c, buf) }
                return
            }
            let head = String(decoding: buf[buf.startIndex ..< end.lowerBound], as: UTF8.self)
            let rest = Data(buf[end.upperBound...]) // GET・OPTIONS に本文はない
            let line = head.components(separatedBy: "\r\n").first ?? ""
            let parts = line.split(separator: " ")
            let method = parts.count > 0 ? String(parts[0]) : "GET"
            let target = parts.count > 1 ? String(parts[1]) : "/"
            let comps = URLComponents(string: "http://127.0.0.1" + target)
            let r = FrameServer.shared.reply(method: method, query: comps?.queryItems ?? [], via: "loopback", path: comps?.path ?? "/latest")
            var text = "HTTP/1.1 \(r.status) \(r.status == 200 ? "OK" : "No Content")\r\n"
            for (k, v) in r.headers { text += "\(k): \(v)\r\n" }
            if r.status != 204 { text += "Content-Length: \(r.body?.count ?? 0)\r\n" }
            text += "Connection: keep-alive\r\n\r\n"
            var out = Data(text.utf8)
            if let body = r.body { out.append(body) }
            c.send(content: out, completion: .contentProcessed { e in
                if e != nil || done { c.cancel() } else { self.read(c, rest) }
            })
        }
    }
}
