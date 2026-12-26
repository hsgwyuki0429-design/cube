// 照合用の画像（tests/debug/nativeDetect.debug.test.ts が書き出す: 名前.rgba と 名前.json）を読む。テストと時間の道具で使う
#if !os(WASI) // Web 版（native/web）には要らない
import Foundation

public struct Fixture {
    public let name: String
    public let width: Int
    public let height: Int
    public let rgba: [UInt8]
    public let region: Region?
    public let markers: [Marker] // JS の検出の結果
    public let unread: [UnreadQuad] // JS の ID の読めない四角（QuadOptions.unread。古い書き出しは空）
}

public func loadFixtures(_ dir: String) throws -> [Fixture] {
    let names = try FileManager.default.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".json") }.sorted()
    return try names.map { file in
        let base = String(file.dropLast(5))
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "\(dir)/\(file)"))) as! [String: Any]
        let rgba = [UInt8](try Data(contentsOf: URL(fileURLWithPath: "\(dir)/\(base).rgba")))
        var region: Region?
        if let r = json["region"] as? [String: Int] { region = Region(x: r["x"]!, y: r["y"]!, w: r["w"]!, h: r["h"]!) }
        let num = { (v: Any?) -> Double in (v as? NSNumber)?.doubleValue ?? 0 }
        let markers = (json["markers"] as? [[String: Any]] ?? []).map { m in
            Marker(
                id: Int(num(m["id"])), corners: (m["corners"] as! [Any]).map(num), side: num(m["side"]), angle: num(m["angle"]),
                rgb: (m["rgb"] as! [Any]).map { Int(num($0)) }, contrastGray: Int(num(m["contrastGray"])), contrastMax: Int(num(m["contrastMax"])), fit: num(m["fit"]))
        }
        // 四角の値は Float64 のビットの 16 進（JSON の数の読み方で最後の桁がずれないように）
        let bits = { (v: Any?) -> Double in Double(bitPattern: UInt64(v as! String, radix: 16)!) }
        let unread = (json["unread"] as? [[String: Any]] ?? []).map { q in UnreadQuad(corners: (q["corners"] as! [Any]).map(bits), side: bits(q["side"])) }
        return Fixture(name: base, width: json["width"] as! Int, height: json["height"] as! Int, rgba: rgba, region: region, markers: markers, unread: unread)
    }
}

/// JS の結果と比べる: 同じ ID が同じ四隅（0.1 画素の丸めの差まで）に、同じ色・差・割合で読めたか
public struct Comparison {
    public var same = 0 // 同じに読めたマーカー
    public var jsOnly: [Int] = []
    public var swiftOnly: [Int] = []
    public var differ: [String] = [] // 同じ ID で値が違う
}

public func compare(_ js: [Marker], _ sw: [Marker]) -> Comparison {
    var c = Comparison()
    var rest = sw
    for m in js {
        guard let k = rest.firstIndex(where: { $0.id == m.id && zip($0.corners, m.corners).allSatisfy { abs($0 - $1) < 0.15 } }) else {
            c.jsOnly.append(m.id)
            continue
        }
        let s = rest.remove(at: k)
        if s.rgb != m.rgb || s.contrastGray != m.contrastGray || s.contrastMax != m.contrastMax || abs(s.fit - m.fit) > 1e-9 {
            c.differ.append("\(m.id): rgb \(m.rgb)/\(s.rgb) gray \(m.contrastGray)/\(s.contrastGray) max \(m.contrastMax)/\(s.contrastMax) fit \(m.fit)/\(s.fit)")
        } else { c.same += 1 }
    }
    c.swiftOnly = rest.map(\.id)
    return c
}
#endif
