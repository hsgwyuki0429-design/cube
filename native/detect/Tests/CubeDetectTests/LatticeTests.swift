// JS のキューブ当てはめ（src/track/shape/lattice.ts）と全く同じ答えになるか。材料は tests/debug/nativeLattice.debug.test.ts が書き出す
// （CUBELATTICE_FIXTURES=フォルダ）。1 ビットでも違えばそこで止めて、どのフレームのどの値かを出す
@testable import CubeDetect
import Foundation
import XCTest

final class LatticeTests: XCTestCase {
    var dir: String {
        get throws {
            guard let d = ProcessInfo.processInfo.environment["CUBELATTICE_FIXTURES"] else { throw XCTSkip("CUBELATTICE_FIXTURES がない") }
            return d
        }
    }

    func testMath() throws {
        let v = try readF64("\(try dir)/math.f64")
        let n = Int(v[0])
        var i = 1
        var sinBad = 0, cosBad = 0, acosBad = 0, h3Bad = 0, h7Bad = 0
        for _ in 0..<n {
            if !same(FdLibm.sin(v[i]), v[i + 1]) { sinBad += 1 }
            if !same(FdLibm.cos(v[i]), v[i + 2]) { cosBad += 1 }
            i += 3
        }
        for _ in 0..<n {
            if !same(FdLibm.acos(v[i]), v[i + 1]) { acosBad += 1 }
            i += 2
        }
        for _ in 0..<n {
            if !same(JSMath.hypot3(v[i], v[i + 1], v[i + 2]), v[i + 3]) { h3Bad += 1 }
            i += 4
        }
        for _ in 0..<n {
            let d = Array(v[i..<(i + 7)])
            if !same(JSMath.hypot(d), v[i + 7]) || !same(JSMath.hypot(Array(d[0..<6])), v[i + 8]) { h7Bad += 1 }
            i += 9
        }
        print("数学の関数で JS と違った数（\(n) 個ずつ）: sin \(sinBad)・cos \(cosBad)・acos \(acosBad)・hypot(3) \(h3Bad)・hypot(6/7) \(h7Bad)")
        XCTAssertEqual(h3Bad, 0)
        XCTAssertEqual(h7Bad, 0)
        XCTAssertEqual(sinBad + cosBad + acosBad, 0, "sin・cos・acos が JS と違う（当てはめの答えがずれうる）")
        XCTAssertTrue([0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.49999999999999994, -0.49999999999999994].map(JSMath.round) == [1, -0.0, 2, -1, 3, -2, 0, -0.0])
    }

    func testTables() throws {
        let v = try readF64("\(try dir)/tables.f64")
        var i = 0
        for o in 0..<24 { for k in 0..<9 { XCTAssertEqual(Double(LATTICE_ORIENTATIONS[o][k]), v[i], "向き \(o)"); i += 1 } }
        for o in 0..<24 { for s in 0..<54 { XCTAssertEqual(Double(CAMERA_SLOTS[o][s]), v[i], "向き \(o) マス \(s)"); i += 1 } }
        for s in 0..<54 {
            let sl = SLOTS[s]
            let mine = sl.c + sl.n + [Double(sl.kind)] + sl.corners.flatMap { $0.flatMap { $0 } }
            for x in mine {
                XCTAssertTrue(same(x, v[i]), "マス \(s)")
                i += 1
            }
        }
        XCTAssertEqual(i, v.count)
    }

    func testSameAsJs() throws {
        let d = try dir
        let files = try FileManager.default.contentsOfDirectory(atPath: d).filter { $0.hasSuffix(".lat") }.sorted()
        XCTAssertFalse(files.isEmpty)
        for file in files {
            let frames = try readLat("\(d)/\(file)")
            let tr = LatticeTracker(cam: frames[0].cam)
            var ok = 0
            var bad: String?
            for (k, fr) in frames.enumerated() {
                tr.cam = fr.cam
                let mine = encodeOut(tr.step(fr.t, fr.markers, fr.quads))
                if let j = (0..<mine.count).first(where: { !same(mine[$0], fr.out[$0]) }) {
                    let diff = (0..<mine.count).filter { !same(mine[$0], fr.out[$0]) }.prefix(8).map { "\(OUT_NAMES[$0]) JS \(fr.out[$0]) Swift \(mine[$0])" }
                    bad = "\(file): フレーム \(k)（t \(fr.t)・マーカー \(fr.markers.count)）で最初に違った: \(OUT_NAMES[j]) … \(diff.joined(separator: " / "))"
                    break
                }
                ok += 1
            }
            print("\(file): \(ok)/\(frames.count) フレーム同じ")
            XCTAssertNil(bad, bad ?? "")
        }
    }

    // 層の回しの読み（src/track/shape/layerPair.ts）と同じ答えか
    func testLayerPair() throws {
        let d = try dir
        let files = try FileManager.default.contentsOfDirectory(atPath: d).filter { $0.hasSuffix(".pair") }.sorted()
        XCTAssertFalse(files.isEmpty)
        for file in files {
            let want = try readF64("\(d)/\(file)")
            let frames = try readLat("\(d)/\(file.dropLast(5)).lat")
            let pair = LayerPair(cam: frames[0].cam)
            var got: [Double] = []
            for fr in frames {
                pair.cam = fr.cam
                pair.push(fr.t, fr.markers)
                if let p = pair.next() { got += [p.t, Double(p.axis), p.fresh ? 1 : 0, p.a0, p.a1, Double(p.face0), Double(p.face1)] }
            }
            pair.finish()
            while let p = pair.next() { got += [p.t, Double(p.axis), p.fresh ? 1 : 0, p.a0, p.a1, Double(p.face0), Double(p.face1)] }
            XCTAssertEqual(got.count, want.count, file)
            let bad = zip(got, want).enumerated().first { !same($0.element.0, $0.element.1) }
            if let bad { XCTFail("\(file): \(bad.offset / 7) 個目の \(bad.offset % 7) 番目が違う（Swift \(bad.element.0)・JS \(bad.element.1)）") }
            print("\(file): \(got.count / 7) 個")
        }
    }
}
