// 照合用の材料（tests/debug/nativeLattice.debug.test.ts が書き出す 名前.lat・math.f64・tables.f64）を読む。テストと時間の道具で使う
#if !os(WASI)
import Foundation

public func readF64(_ path: String) throws -> [Double] {
    let d = try Data(contentsOf: URL(fileURLWithPath: path))
    return d.withUnsafeBytes { raw in Array(raw.bindMemory(to: Double.self)) }
}

@inline(__always) public func same(_ a: Double, _ b: Double) -> Bool { a.bitPattern == b.bitPattern || (a.isNaN && b.isNaN) }

public struct LatFrame {
    public var t: Double
    public var cam: LatticeCamera
    public var markers: [LatticeMarker]
    public var quads: [LatticeQuad]
    public var out: [Double] // 答え（JS の書き方のまま）
}

public func readLat(_ path: String) throws -> [LatFrame] {
    let v = try readF64(path)
    var i = 0
    func next() -> Double { defer { i += 1 }; return v[i] }
    var frames: [LatFrame] = []
    while i < v.count {
        let t = next()
        let cam = LatticeCamera(f: next(), cx: next(), cy: next())
        let nm = Int(next()), nq = Int(next())
        var markers: [LatticeMarker] = []
        for _ in 0..<nm {
            let id = Int(next()), side = next()
            markers.append(LatticeMarker(id: id, corners: (0..<8).map { _ in next() }, side: side))
        }
        var quads: [LatticeQuad] = []
        for _ in 0..<nq {
            let side = next()
            quads.append(LatticeQuad(corners: (0..<8).map { _ in next() }, side: side))
        }
        let out = (0..<(1 + 12 + 3 + 5 + 54 + 6)).map { _ in next() }
        frames.append(LatFrame(t: t, cam: cam, markers: markers, quads: quads, out: out))
    }
    return frames
}

#endif

// Swift の答えを JS と同じ並びにする
public func encodeOut(_ o: LatticeOut) -> [Double] {
    var v: [Double] = [Double(o.status.rawValue)]
    if let p = o.pose { v += p.R + p.t } else { v += [Double](repeating: .nan, count: 12) }
    if let tr = o.turn { v += [Double(tr.axis), Double(tr.layer), tr.angle] } else { v += [.nan, .nan, .nan] }
    v += [o.turnStart, Double(o.inliers), Double(o.outliers), Double(o.quadHits), Double(o.freeHits)]
    if let s = o.sight { v += s.map { Double($0) } } else { v += [Double](repeating: .nan, count: 54) }
    if let e = o.ended { v += [Double(e.axis), Double(e.layer), Double(e.quarters), e.start, e.end, e.cameraAxis] } else { v += [Double](repeating: .nan, count: 6) }
    return v
}

public let OUT_NAMES: [String] = ["status"] + (0..<9).map { "R\($0)" } + ["tx", "ty", "tz", "axis", "layer", "angle", "turnStart", "inliers", "outliers", "quadHits", "freeHits"]
    + (0..<54).map { "sight\($0)" } + ["e.axis", "e.layer", "e.quarters", "e.start", "e.end", "e.cameraAxis"]

