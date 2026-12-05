// カメラの VideoFrame を Worker で描いたときの向きを、映像（video 要素）の向きに合わせる。
//
// iPhone（Safari）では、カメラの映像から作った VideoFrame を Worker の canvas に描くと、端末の向きの回転が落ちる（カメラの
// センサーの向きのまま、映像の大きさに引き伸ばして描かれる）。縦持ちで 90°、逆向きの横持ちで 180° 回った絵を認識していたので、
// 読み取りの図（面の格子）が映っているキューブと合わず、センサーの向きの横持ちのときだけ合っていた（2026-12-05、実機の画面）。
// どの端末でどう描かれるかは決め打ちせず、本体が時々 video 要素を小さく描いた絵（正しい向き）を添え、Worker が自分で描いた絵と
// 4 通りの回転で比べて、いちばん合う回転で描く（drawTurned）。ImageBitmap（今までのやり方）は正しい向きなので回さない。
//
// 比べるのは縦横を N×N に引き伸ばした明るさ。90° 回すと縦横が入れ替わるが、引き伸ばした絵どうしなら回転はマスの入れ替えだけになる
// （横長の絵を N×N にしてから 90° 回したもの = 縦長に回した絵を N×N にしたもの）。

export const TURN_REF_N = 24;
// 映像の絵を添える間隔（ms）。端末を回したときは映像の大きさが変わるので、そのときはすぐ添える
export const TURN_REF_MS = 400;

// RGBA の絵（w×h）を N×N の明るさに（マスごとに数点の平均）
export function sampleGray(data: Uint8ClampedArray | Uint8Array, w: number, h: number, n = TURN_REF_N): Uint8Array {
  const out = new Uint8Array(n * n);
  const S = 3; // 1 マスで縦横 3 点
  for (let gy = 0; gy < n; gy++) {
    for (let gx = 0; gx < n; gx++) {
      let sum = 0;
      for (let sy = 0; sy < S; sy++) {
        const y = Math.min(h - 1, Math.floor(((gy + (sy + 0.5) / S) * h) / n));
        for (let sx = 0; sx < S; sx++) {
          const x = Math.min(w - 1, Math.floor(((gx + (sx + 0.5) / S) * w) / n));
          const i = (y * w + x) * 4;
          sum += (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        }
      }
      out[gy * n + gx] = Math.round(sum / (S * S));
    }
  }
  return out;
}

// N×N の絵を時計回りに q × 90° 回す（画像の座標: 右 = +x・下 = +y）
export function rotateGrid(g: Uint8Array, n: number, q: number): Uint8Array {
  q = ((q % 4) + 4) % 4;
  if (!q) return g;
  const out = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // 回した後の (x, y) に来る元のマス
      const [sx, sy] = q === 1 ? [y, n - 1 - x] : q === 2 ? [n - 1 - x, n - 1 - y] : [n - 1 - y, x];
      out[y * n + x] = g[sy * n + sx];
    }
  }
  return out;
}

// 明るさの平均をそろえた差（1 マスあたり）
function diff(a: Uint8Array, b: Uint8Array): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  const d0 = (mb - ma) / a.length;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(b[i] - a[i] - d0);
  return s / a.length;
}

// 描いた絵（drawn）を時計回りに何回 90° 回すと映像の絵（ref）に合うか。はっきり合う回転がなければ 0（今のまま）
export function bestTurn(ref: Uint8Array, drawn: Uint8Array, n = TURN_REF_N): { turn: number; scores: number[] } {
  const scores = [0, 1, 2, 3].map((q) => diff(ref, rotateGrid(drawn, n, q)));
  let turn = 0;
  for (let q = 1; q < 4; q++) if (scores[q] < scores[turn]) turn = q;
  // 模様の少ない絵（壁だけ）では回転の差が出ない: 今のままより半分以下に減るときだけ回す
  if (turn && !(scores[turn] < scores[0] * 0.5 && scores[0] > 4)) turn = 0;
  return { turn, scores };
}

// Worker の中の、VideoFrame を描く向き（時計回りの 90° の数）。同じ回転が 2 回続いたら切り替える（1 回の外れで回さない）
export class FrameTurn {
  turn = 0;
  private pending = 0;
  private count = 0;

  // ref: 映像の絵、drawn: 今の向きで描いた絵（どちらも N×N）。向きが変わったら true
  update(ref: Uint8Array, drawn: Uint8Array, n = TURN_REF_N): boolean {
    const d = bestTurn(ref, drawn, n).turn;
    if (!d) {
      this.pending = 0;
      this.count = 0;
      return false;
    }
    if (d === this.pending) this.count++;
    else {
      this.pending = d;
      this.count = 1;
    }
    if (this.count < 2) return false;
    this.turn = (this.turn + d) % 4;
    this.pending = 0;
    this.count = 0;
    return true;
  }
}

// VideoFrame（など）を w×h の canvas に、時計回りに turn × 90° 回して描く。90°・270° のときは横と縦を入れ替えた大きさで描いてから回す
export function drawTurned(ctx: OffscreenCanvasRenderingContext2D, img: CanvasImageSource, w: number, h: number, turn: number): void {
  if (!turn) {
    ctx.drawImage(img, 0, 0, w, h);
    return;
  }
  ctx.save();
  if (turn === 1) ctx.setTransform(0, 1, -1, 0, w, 0);
  else if (turn === 2) ctx.setTransform(-1, 0, 0, -1, w, h);
  else ctx.setTransform(0, -1, 1, 0, 0, h);
  if (turn === 2) ctx.drawImage(img, 0, 0, w, h);
  else ctx.drawImage(img, 0, 0, h, w);
  ctx.restore();
}
