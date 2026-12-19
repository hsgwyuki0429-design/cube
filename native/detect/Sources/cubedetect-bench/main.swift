// 照合用の画像で、JS と同じに読めたかと 1 枚の時間を出す: swift run -c release cubedetect-bench フォルダ [繰り返し]
import CubeDetect
import Foundation

let args = CommandLine.arguments
guard args.count > 1 else {
    print("使い方: cubedetect-bench フォルダ [繰り返し]")
    exit(1)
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
