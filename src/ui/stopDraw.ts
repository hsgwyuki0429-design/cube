// 止めた後の画面（src/ui/StoppedScreen.tsx）とリザルト画面の canvas の共通の部品: 大きさ合わせと、1 回の描画の時間を数える（drawStats。E2E が読む）

// 描いた回数・時間（ms）の合計・最大・2ms を超えた回数。sized: canvas の大きさを決め直した描画（初めの 1 回・画面の大きさが変わった）の
// 回数とその中の最大（画素の入れ物を作り直すので重い）。steadyMax: それ以外の描画の最大
export const drawStats = { n: 0, total: 0, max: 0, over2: 0, sized: 0, sizedMax: 0, steadyMax: 0, list: [] as number[] };
let sizedNow = false;
export function drawTimed(f: () => void): void {
  sizedNow = false;
  const t0 = performance.now();
  f();
  const ms = performance.now() - t0;
  drawStats.n++;
  drawStats.total += ms;
  if (ms > drawStats.max) drawStats.max = ms;
  if (ms > 2) drawStats.over2++;
  if (sizedNow) drawStats.sizedMax = Math.max(drawStats.sizedMax, ms);
  else drawStats.steadyMax = Math.max(drawStats.steadyMax, ms);
  if (drawStats.list.length < 400) drawStats.list.push(Math.round(ms * 100) / 100);
}

// 表示の大きさ（CSS の px）。描くたびに測るとレイアウトを強いるので、ResizeObserver で測った値を渡す（watchSize）
export interface Size {
  w: number;
  h: number;
}

// canvas の大きさを見張り、変わったら（と最初に）draw を呼ぶ。戻り値で見張りをやめる
export function watchSize(canvas: HTMLCanvasElement, size: Size, draw: () => void): () => void {
  const ro = new ResizeObserver((es) => {
    const r = es[es.length - 1].contentRect;
    if (Math.round(r.width) === size.w && Math.round(r.height) === size.h) return;
    size.w = Math.round(r.width);
    size.h = Math.round(r.height);
    draw();
  });
  ro.observe(canvas);
  return () => ro.disconnect();
}

// canvas の大きさを表示の大きさ × 画素の比に合わせ、表示の座標で描けるようにする
export function fitCanvas(canvas: HTMLCanvasElement, size: Size): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!size.w || !size.h) return null;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = size.w;
  const h = size.h;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    drawStats.sized++;
    sizedNow = true;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}
