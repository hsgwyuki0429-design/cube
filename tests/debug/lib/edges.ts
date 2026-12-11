// タイムの端（最初の手の回し始め・最後の手の回し終わり）の棚卸し（docs/history.md の「タイムの端」）。realVideo の REAL_EDGES_OUT が使う。
// 端ごとに、端の手の層がカメラから見てどこにあるか（カメラを向いた面・奥・下・上・横）と、端のまわりのフレームで層の側面のマス・面そのものが
// どれだけ見えて読めたか（指で隠れた・読めない）を数える。理由の分け方はまとめの側（scripts/bench/edgesum.py）で決める。
import { NORMAL, ORIENTATIONS, apply, moveFace } from "../../../src/cube/model";
import { cellInLayer, cellOnFace } from "../../../src/track/timing";

export interface EdgeFrame {
  t: number;
  faces: { slot: number; H: number[]; ids: number[]; masked: boolean[]; shift: ([number, number] | null)[] | null; held?: boolean }[];
}

// 端の手の層の向き（カメラの座標: +x 右・+y 上・+z カメラ側）
export function layerSide(move: number, orient: number): { side: string; n: number[] } {
  const n = apply(ORIENTATIONS[orient], NORMAL[moveFace(move)]);
  const side = n[2] > 0.5 ? "front" : n[2] < -0.5 ? "back" : n[1] > 0.5 ? "top" : n[1] < -0.5 ? "bottom" : "side";
  return { side, n: n.map((v) => Math.round(v * 100) / 100) };
}

// 端のまわり [from, to] のフレームで、層の側面のマス・面そのものの見え方
export function layerSight(frames: EdgeFrame[], move: number, orient: number, from: number, to: number) {
  const face = moveFace(move);
  const s = { frames: 0, withFaces: 0, layerFrames: 0, layerCells: 0, layerRead: 0, layerMasked: 0, faceFrames: 0, faceRead: 0 };
  for (const f of frames) {
    if (f.t < from || f.t > to) continue;
    s.frames++;
    if (f.faces.length) s.withFaces++;
    let any = false;
    let onFace = false;
    for (const x of f.faces) {
      for (let c = 0; c < 9; c++) {
        if (cellOnFace(orient, x.slot, c, face)) {
          if (c === 4) onFace = true;
          if (x.shift?.[c]) s.faceRead++;
          continue;
        }
        if (!cellInLayer(orient, x.slot, c, face)) continue;
        any = true;
        s.layerCells++;
        if (x.shift?.[c]) s.layerRead++;
        else if (x.masked[c]) s.layerMasked++;
      }
    }
    if (any) s.layerFrames++;
    if (onFace) s.faceFrames++;
  }
  return s;
}
