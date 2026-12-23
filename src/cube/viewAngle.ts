// スマホの角度: ソルブ中のキューブの向き（solveShow.ts の body）はそのままで、カメラの高さだけを変えたとして、2 面がカメラを向いている時間が
// いちばん長くなる角度を探す（佑樹さん 2026-12-23 の案。2 面見えている時間が長いほどよい、という仮定。docs/history.md の「スマホの角度」）。
// 高さ = 持っているキューブから見た角度（0° = 正面・90° = 真上）。左右は手がかぶるので変えない。指で隠れる分は入らない。DOM を知らない
import type { SolveShow } from "./solveShow";

// 2 番目に正面を向いた面がこの角度より寝ていると、2 面とも読めることが少ない（実機: 60° まで 6〜8 割・70° より寝ると 4 割以下）
const SEEN_COS = Math.cos((65 * Math.PI) / 180);
const MIN_BODY = 100; // 向きがこれより少ないソルブ（2 秒）では決めない
const SMOOTH = 5; // 前後 5° でならす（スマホは 1° ずつ置けない）
const NEAR = 0.02; // いちばん長い角度とこれしか違わなければ、今に近い方を選ぶ
const MIN_GAIN = 0.08; // いちばん長い角度でも、時間の割合がこれより増えなければ、今のままでよい
const MIN_TURN = 8; // 度

export interface ViewAngle {
  now: number; // 今のカメラの高さ（度）
  best: number;
  share: number; // 2 面がカメラを向いていた時間の割合（0〜1）
  bestShare: number; // best にしたとき
  move: number; // すすめる動き（度。5° 刻み・正 = もっと上から・0 = 今のままでよい）
}

// 向きの読みが足りないときは null。flip: 自分の方を向いたカメラ（solveShow と同じ値。カメラは解く人の反対側にある）
export function viewAngle(show: Pick<SolveShow, "body" | "tilt">, flip = false): ViewAngle | null {
  const { body, tilt } = show;
  if (!tilt || body.length < MIN_BODY) return null;
  // カメラのある向き（解いた人から見た枠）: tilt の逆で z（カメラ側。flip なら −z）を戻す = tilt の回転行列の 3 行目
  const side = flip ? -1 : 1;
  const [x, y, z, w] = tilt;
  const eye = [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)].map((c) => side * c);
  const now = (Math.asin(Math.max(-1, Math.min(1, eye[1]))) * 180) / Math.PI;
  const az = Math.atan2(eye[0], eye[2]);
  const shareAt = (deg: number): number => {
    const h = (deg * Math.PI) / 180;
    const v = [Math.sin(az) * Math.cos(h), Math.sin(h), Math.cos(az) * Math.cos(h)];
    let n = 0;
    for (const [, a, b, c, d] of body) {
      // 3 つの軸の面の向き（回転行列の列）と v の内積。向かい合う面はどちらかが必ずこちらを向くので、大きさだけ見る
      const p = Math.abs((1 - 2 * (b * b + c * c)) * v[0] + 2 * (a * b + c * d) * v[1] + 2 * (a * c - b * d) * v[2]);
      const q = Math.abs(2 * (a * b - c * d) * v[0] + (1 - 2 * (a * a + c * c)) * v[1] + 2 * (b * c + a * d) * v[2]);
      const r = Math.abs(2 * (a * c + b * d) * v[0] + 2 * (b * c - a * d) * v[1] + (1 - 2 * (a * a + b * b)) * v[2]);
      if (p + q + r - Math.max(p, q, r) - Math.min(p, q, r) > SEEN_COS) n++;
    }
    return n / body.length;
  };
  const raw = Array.from({ length: 91 }, (_, i) => shareAt(i));
  const smooth = raw.map((_, i) => {
    const part = raw.slice(Math.max(0, i - SMOOTH), i + SMOOTH + 1);
    return part.reduce((s, g) => s + g, 0) / part.length;
  });
  const top = Math.max(...smooth);
  let best = 0;
  smooth.forEach((s, i) => {
    if (s >= top - NEAR && (smooth[best] < top - NEAR || Math.abs(i - now) < Math.abs(best - now))) best = i;
  });
  const share = shareAt(now);
  const bestShare = smooth[best];
  const turn = best - now;
  const move = top - share >= MIN_GAIN && Math.abs(turn) >= MIN_TURN ? Math.round(turn / 5) * 5 : 0;
  return { now, best, share, bestShare, move };
}
