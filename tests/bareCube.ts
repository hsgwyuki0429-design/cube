// 枠なしのシール（6.7mm の模様だけ）を貼った、揃えたキューブの絵（RGBA）。1 画素ずつ、どの面のどこが写るかを求めて塗る
import { COLDIR, NORMAL, ROWDIR } from "../src/cube/model";
import { BARE54_CODES } from "../src/aruco/codes";
import { designOf, markerScale } from "../src/aruco/design";
import { MARKER_SIDE } from "../src/track/shape/model";
import type { Pose } from "../src/track/shape/fit";
import type { PixelSource } from "../src/vision/image";

const BODY = [[245, 245, 240], [190, 40, 35], [30, 180, 80], [240, 230, 30], [250, 140, 20], [25, 70, 150]];
const CELL = MARKER_SIDE / markerScale(designOf("mm67n")) / 3;

/** place: ID ごとの右・下・時計回りの傾き（src/track/shape/placement.ts と同じ） */
export function drawBare(w: number, h: number, f: number, { R, t }: Pose, place?: ArrayLike<number>, codes: readonly number[] = BARE54_CODES): PixelSource {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const rot = (v: readonly number[]) => [0, 1, 2].map((r) => R[r * 3] * v[0] + R[r * 3 + 1] * v[1] + R[r * 3 + 2] * v[2]);
  const faces = NORMAL.map((n, face) => {
    const N = rot(n);
    return { face, N, d: N[0] * (t[0] + 1.5 * N[0]) + N[1] * (t[1] + 1.5 * N[1]) + N[2] * (t[2] + 1.5 * N[2]), col: rot(COLDIR[face]), row: rot(ROWDIR[face]) };
  }).filter((x) => x.d < 0); // カメラを向いた面
  const shade = (x: number, y: number): readonly number[] => {
    for (const { face, N, d, col, row } of faces) {
      const l = d / (N[0] * x + N[1] * y + N[2]);
      if (!(l > 0)) continue;
      const q = [l * x - t[0], l * y - t[1], l - t[2]];
      const a = q[0] * col[0] + q[1] * col[1] + q[2] * col[2];
      const b = q[0] * row[0] + q[1] * row[1] + q[2] * row[2];
      if (Math.abs(a) > 1.5 || Math.abs(b) > 1.5) continue;
      const c = Math.min(2, Math.floor(a + 1.5));
      const r = Math.min(2, Math.floor(b + 1.5));
      let u = a - (c - 1);
      let v = b - (r - 1);
      if (Math.max(Math.abs(u), Math.abs(v)) > 0.46) return [25, 25, 25];
      const id = face * 9 + r * 3 + c;
      if (place) {
        const cs = Math.cos(place[id * 3 + 2]);
        const sn = Math.sin(place[id * 3 + 2]);
        const [p, s] = [u - place[id * 3], v - place[id * 3 + 1]];
        [u, v] = [cs * p + sn * s, -sn * p + cs * s];
      }
      const i = Math.floor(u / CELL + 1.5);
      const j = Math.floor(v / CELL + 1.5);
      const ink = i >= 0 && i < 3 && j >= 0 && j < 3 && !((codes[id] >> (j * 3 + i)) & 1);
      return ink ? (face === 5 ? [240, 240, 240] : [30, 30, 30]) : BODY[face];
    }
    return [120, 110, 100];
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      // 2×2 点の平均
      const s = [0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const c = shade((x + (k & 1) * 0.5 + 0.25 - w / 2) / f, (y + (k >> 1) * 0.5 + 0.25 - h / 2) / f);
        for (let m = 0; m < 3; m++) s[m] += c[m] / 4;
      }
      for (let m = 0; m < 3; m++) data[at + m] = s[m];
    }
  return { data, width: w, height: h };
}
