// 照合用の画像で、JS と同じに読めたかと 1 枚の時間を出す: swift run -c release cubedetect-bench フォルダ [繰り返し]
// 実物の動画: swift run -c release cubedetect-bench nv12 a.nv12 1280 720 [答えの書き出し先] [縦にした映像の焦点距離（書き出しの focal）]（アプリの読みと同じ: LiveDetector・縮めない・四角ありと、当てはめ 2 つ。書き出しは検出を変える前と後で cmp する。
//   材料は ffmpeg -noautorotate -i 240fps の書き出し -vf scale=out_range=full,format=nv12 -fps_mode passthrough -f rawvideo a.nv12）
// キューブ当てはめ: swift run -c release cubedetect-bench lattice フォルダ（tests/debug/nativeLattice.debug.test.ts の書き出し）
import CubeDetect
import Foundation

let args = CommandLine.arguments
guard args.count > 1 else {
    print("使い方: cubedetect-bench フォルダ [繰り返し] / cubedetect-bench lattice フォルダ")
    exit(1)
}
if args[1] == "lattice" {
    let dir = args[2]
    for file in try FileManager.default.contentsOfDirectory(atPath: dir).filter({ $0.hasSuffix(".lat") }).sorted() {
        let frames = try readLat("\(dir)/\(file)")
        var best = Double.infinity
        var sameN = 0
        for rep in 0..<3 {
            let tr = LatticeTracker(cam: frames[0].cam)
            var n = 0
            let t0 = DispatchTime.now().uptimeNanoseconds
            for fr in frames {
                tr.cam = fr.cam
                let o = tr.step(fr.t, fr.markers, fr.quads)
                if rep == 0 && n == sameN {
                    let mine = encodeOut(o)
                    if (0..<mine.count).allSatisfy({ CubeDetect.same(mine[$0], fr.out[$0]) }) { sameN += 1 }
                }
                n += 1
            }
            best = min(best, Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6 / Double(frames.count))
        }
        var pairMs = Double.infinity
        for _ in 0..<3 {
            let pair = LayerPair(cam: frames[0].cam)
            let t0 = DispatchTime.now().uptimeNanoseconds
            for fr in frames {
                pair.cam = fr.cam
                pair.push(fr.t, fr.markers)
                _ = pair.next()
            }
            pairMs = min(pairMs, Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6 / Double(frames.count))
        }
        print(String(format: "%@: %d フレーム・JS と同じ %d・1 フレーム %.3fms・層の回しの読み %.3fms", file, frames.count, sameN, best, pairMs))
    }
    exit(0)
}
if args[1] == "nv12" {
    let w = Int(args[3])!, h = Int(args[4])!
    let data = try Data(contentsOf: URL(fileURLWithPath: args[2]), options: .alwaysMapped)
    var opt = QuadOptions()
    opt.unread = true
    let det = LiveDetector(options: opt, shrinkSide: .infinity)
    var times: [Double] = [], stage = [Double](repeating: 0, count: 5), markers = 0, text = ""
    var reads: [(m: [LatticeMarker], q: [LatticeQuad])] = []
    // 縦にする（NativeReader と同じ）
    let up = { (c: [Double]) -> [Double] in
        var o = c
        for k in 0..<4 {
            o[2 * k] = Double(h - 1) - c[2 * k + 1]
            o[2 * k + 1] = c[2 * k]
        }
        return o
    }
    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        let size = w * h * 3 / 2
        for k in 0..<raw.count / size {
            let p = raw.baseAddress!.assumingMemoryBound(to: UInt8.self) + k * size
            // 読み込みの待ちを時間に入れない
            var touch = 0
            for i in stride(from: 0, to: size, by: 4096) { touch &+= Int(p[i]) }
            let t0 = DispatchTime.now().uptimeNanoseconds
            let found = det.detect(YUVImage(y: p, yRow: w, uv: p + w * h, uvRow: w, width: w, height: h))
            times.append(Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6)
            let s = det.lastStats
            for (j, v) in [s.msLuma, s.msThresh, s.msRuns, s.msComp, s.msCand].enumerated() { stage[j] += v }
            markers += found.count
            reads.append((found.map { LatticeMarker(id: $0.id, corners: up($0.corners), side: $0.side) }, det.unread.map { LatticeQuad(corners: up($0.corners), side: $0.side) }))
            if touch < 0 || args.count > 5 {
                for m in found { text += "\(k) \(m.id) \(m.corners) \(m.side) \(m.angle) \(m.rgb) \(m.contrastGray) \(m.contrastMax) \(m.fit)\n" }
                for q in det.unread { text += "\(k) - \(q.corners) \(q.side)\n" }
            }
        }
    }
    // 当てはめ: 読みに使う方（四角なし）と 3D 用（四角あり・holdBody なし）。3 回通したいちばん速い回
    let cam = LatticeCamera(f: args.count > 6 ? Double(args[6])!  : 903, cx: Double(h) / 2, cy: Double(w) / 2)
    var motion = LatticeOptions()
    motion.holdBody = 0
    for (name, opt, quads) in [("読み", LatticeOptions(), false), ("3D（四角あり）", motion, true)] {
        var best = Double.infinity, tracked = 0
        for rep in 0..<3 {
            let tr = LatticeTracker(cam: cam, options: opt)
            var outs: [LatticeOut] = []
            outs.reserveCapacity(reads.count)
            let t0 = DispatchTime.now().uptimeNanoseconds
            for (k, r) in reads.enumerated() { outs.append(tr.step(Double(k) * 1000 / 240, r.m, quads ? r.q : [])) }
            best = min(best, Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6 / Double(reads.count))
            if rep == 0 {
                tracked = outs.filter { $0.status == .track }.count
                if args.count > 5 { for (k, o) in outs.enumerated() { text += "\(k) \(name) \(encodeOut(o))\n" } }
            }
        }
        print(String(format: "当てはめ・\(name): 1 枚 %.3fms・追えた %d/%d", best, tracked, reads.count))
    }
    if args.count > 5 { try text.write(toFile: args[5], atomically: true, encoding: .utf8) }
    let n = Double(times.count)
    times.sort()
    print(String(format: "%d フレーム・マーカー %.2f 個: 1 枚 平均 %.2fms・中央 %.2fms・90%% %.2fms", times.count, Double(markers) / n, times.reduce(0, +) / n, times[times.count / 2], times[times.count * 9 / 10]))
    print("段ごと（1 枚の平均 ms）: " + zip(["明るさ", "二値化", "ラン", "連結成分", "候補"], stage).map { String(format: "\($0) %.2f", $1 / n) }.joined(separator: "・"))
    exit(0)
}
let fixtures = try loadFixtures(args[1])
let reps = args.count > 2 ? Int(args[2]) ?? 5 : 5
let det = QuadDetector()
var same = 0, jsOnly = 0, swOnly = 0, differ = 0, js = 0
var times: [Double] = []
var stage = [Double](repeating: 0, count: 5)
for f in fixtures {
    var found: [Marker] = []
    for _ in 0..<reps {
        let t0 = DispatchTime.now().uptimeNanoseconds
        found = f.rgba.withUnsafeBufferPointer { p in
            det.detect(PackedImage(data: p.baseAddress!, width: f.width, height: f.height, rowBytes: f.width * 4), region: f.region)
        }
        times.append(Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6)
        let s = det.stats
        for (k, v) in [s.msLuma, s.msThresh, s.msRuns, s.msComp, s.msCand].enumerated() { stage[k] += v }
    }
    let c = compare(f.markers, found)
    same += c.same
    jsOnly += c.jsOnly.count
    swOnly += c.swiftOnly.count
    differ += c.differ.count
    js += f.markers.count
    if !c.jsOnly.isEmpty || !c.swiftOnly.isEmpty || !c.differ.isEmpty {
        print("\(f.name): JS だけ \(c.jsOnly) Swift だけ \(c.swiftOnly) 違う \(c.differ.prefix(3))")
    }
}
times.sort()
let mean = times.reduce(0, +) / Double(max(1, times.count))
print(String(format: "画像 %d 枚・JS のマーカー %d: 同じ %d・JS だけ %d・Swift だけ %d・値が違う %d", fixtures.count, js, same, jsOnly, swOnly, differ))
print(String(format: "1 枚 平均 %.2fms・中央 %.2fms・90%% %.2fms・最大 %.2fms", mean, times[times.count / 2], times[times.count * 9 / 10], times.last ?? 0))
print(String(format: "段ごと（1 枚の平均 ms）: 明るさ %.2f・二値化 %.2f・ラン %.2f・連結成分 %.2f・候補 %.2f", stage[0] / Double(times.count), stage[1] / Double(times.count), stage[2] / Double(times.count), stage[3] / Double(times.count), stage[4] / Double(times.count)))
