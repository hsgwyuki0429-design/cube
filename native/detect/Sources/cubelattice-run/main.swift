// 書き出しの Swift の読み（.lat。tests/debug/realVideo.debug.test.ts の REAL_NATIVE_LAT_OUT が書く）を、今の Swift のキューブ当てはめで読み直す。
// 読み取りの試作を Swift で作って、実物の動画の結果（手順・タイム）で比べるための道具（docs/native.md の「Swift で読む」）。
//   swift run -c release cubelattice-run 入力.lat 出力.lat ['{"holdBody":0}']
// 出力は入力と同じ形で、答えだけを読み直したものに替える（3D 用の 2 つ目の当てはめの答え・焦点距離 −1 の行はそのまま）。
// 出力は realVideo の REAL_NATIVE_SWIFT=出力.lat で精密解析に通す
import CubeDetect
import Foundation

let args = CommandLine.arguments
guard args.count >= 3 else {
    print("使い方: cubelattice-run 入力.lat 出力.lat ['{\"holdBody\":0}']")
    exit(1)
}
var opts = LatticeOptions()
if args.count > 3, let d = try JSONSerialization.jsonObject(with: Data(args[3].utf8)) as? [String: Double] {
    for (k, x) in d {
        switch k {
        case "freePenalty": opts.freePenalty = x
        case "startPenalty": opts.startPenalty = x
        case "minHits": opts.minHits = x
        case "lostMs": opts.lostMs = x
        case "endAngle": opts.endAngle = x
        case "stopRate": opts.stopRate = x
        case "holdBody": opts.holdBody = x
        case "holdPenalty": opts.holdPenalty = x
        case "holdMin": opts.holdMin = Int(x)
        default: print("知らない設定: \(k)"); exit(1)
        }
    }
}
let frames = try readLat(args[1])
var tr: LatticeTracker? = nil
var pair: LayerPair? = nil // 層の回しの読み（NativeReader と同じく、答えを「回し終わり」の欄に入れる）
var v: [Double] = []
v.reserveCapacity(frames.count * 200)
let t0 = Date()
var n = 0
for fr in frames {
    var out = fr.out
    if fr.cam.f > 0 {
        if let tr { tr.cam = fr.cam } else { tr = LatticeTracker(cam: fr.cam, options: opts) }
        out = encodeOut(tr!.step(fr.t, fr.markers, fr.quads))
        if pair == nil { pair = LayerPair(cam: fr.cam) }
        pair!.cam = fr.cam
        pair!.push(fr.t, fr.markers)
        pair!.next()?.write(&out)
        n += 1
    }
    v += [fr.t, fr.cam.f, fr.cam.cx, fr.cam.cy, Double(fr.markers.count), Double(fr.quads.count)]
    for m in fr.markers { v += [Double(m.id), m.side] + m.corners }
    for q in fr.quads { v += [q.side] + q.corners }
    v += out
}
let ms = Date().timeIntervalSince(t0) * 1000
try v.withUnsafeBufferPointer { Data(buffer: $0) }.write(to: URL(fileURLWithPath: args[2]))
print("\(n) フレームを読み直した（\(String(format: "%.0f", ms)) ms・1 フレーム \(String(format: "%.3f", ms / Double(max(1, n)))) ms）")
