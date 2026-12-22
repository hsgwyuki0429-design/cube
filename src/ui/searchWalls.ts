// 止めた後の画面の「挟み撃ち」: 精密解析の解き直しを、前から（黒）と後ろから（アクセントの色）の 2 つの壁で描く。壁の先 = そこまで追えた時刻
// なので、すき間が狭くなるほど答えに近い。壁の中は一番よい仮説の手、壁の歯はコストのよい仮説（長いほど一番に近い）、すき間には調べた数を
// すき間の大きさに伸び縮みさせて描く。縦持ちは上と下、横持ちは左と右から迫る。文字のうち日本語は DOM（canvas だと初めの 1 回が重い）。
// 描くのは canvas。1 回 2ms 以下（drawTimed に数える）
import { MOVE_NAMES } from "../cube/model";
import { NEAR_COST, type SearchShow, RIVALS } from "../vision/showProtocol";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

const MIN_WALL = 0.07; // 壁のいちばん薄いとき（まだ進んでいない）
const MIN_GAP = 0.16; // つながるまで残すすき間（前後が追い越しても数字を見せる）
const MIN_GAP_WIDE = 0.3; // 横持ち（すき間の横幅に数字と文字が入るだけ）
const TOOTH = 0.09; // 歯のいちばん長いとき
const FOLLOW = 0.14; // 1 フレームで近づく割合

export interface WallGoal {
  f: number; // 前からの壁の先（0〜1）
  b: number; // 後ろからの壁の厚さ（0〜1）
}

// 壁の厚さ: 追えた時刻をソルブの長さで割ったもの。合わせてすき間がなくなるときは同じ割合で縮める（前後は同じ所を追い越して探す）。
// つながったら、つないだ時刻で合わさる（端に寄りすぎると片方の手が読めないので 0.3〜0.7）
export function wallGoal(s: SearchShow, startT: number, endT: number, tall = true): WallGoal {
  const at = (t: number) => Math.min(1, Math.max(0, (t - startT) / Math.max(1, endT - startT)));
  if (s.meetT !== null) {
    const m = Math.min(0.7, Math.max(0.3, at(s.meetT)));
    return { f: m, b: 1 - m };
  }
  const f = s.f.t === null ? 0 : at(s.f.t);
  const b = s.b.t === null ? 0 : 1 - at(s.b.t);
  const room = 1 - (tall ? MIN_GAP : MIN_GAP_WIDE) - 2 * MIN_WALL;
  const k = Math.min(room, room / Math.max(1e-6, f + b));
  return { f: MIN_WALL + f * k, b: MIN_WALL + b * k };
}

// 歯の長さ（0〜1）: 一番よい仮説とのコストの差。仮説がない所は 0
export function teethOf(rivals: readonly number[]): number[] {
  return Array.from({ length: RIVALS }, (_, i) => (i < rivals.length ? 1 / (1 + rivals[i] / NEAR_COST) : 0));
}

// 並べ替え: コストの順のままだと階段になるので、歯の場所を散らす
const PLACE = [5, 8, 2, 10, 0, 6, 11, 3, 7, 1, 9, 4];

export interface WallColors {
  ink: string;
  paper: string;
  accent: string;
}

// なめらかに追う今の形
export class Walls {
  f = MIN_WALL;
  b = MIN_WALL;
  private teeth = [new Array<number>(RIVALS).fill(0), new Array<number>(RIVALS).fill(0)];
  private widths = new Map<string, { w: number; a: number; d: number }>();

  // edge: 横持ちの右端の空ける幅（切り欠き）。描いて、すき間の真ん中の下の端（「通り調べた」を置く所。表示の座標）を返す
  draw(canvas: HTMLCanvasElement, size: Size, s: SearchShow, goalOf: (tall: boolean) => WallGoal, edge: number, seen: number, font: string, colors: WallColors): { x: number; y: number } | null {
    let at: { x: number; y: number } | null = null;
    drawTimed(() => {
      const c = fitCanvas(canvas, size);
      if (!c) return;
      const { ctx, w, h } = c;
      const meet = s.meetT !== null;
      const tall = h >= w;
      const goal = goalOf(tall);
      const speed = meet ? 0.35 : FOLLOW;
      this.f += (goal.f - this.f) * speed;
      this.b += (goal.b - this.b) * speed;
      const L = tall ? h : w;
      const T = tall ? w : h;
      // 進む向きの a〜b、横の x から幅 t の四角
      const bar = (a: number, b: number, x: number, t: number) => (tall ? ctx.fillRect(x, a, t, b - a) : ctx.fillRect(a, x, b - a, t));
      const ends = [this.f * L, this.b * L];
      const tw = T / RIVALS;
      [s.f, s.b].forEach((d, side) => {
        const e = ends[side];
        const teeth = teethOf(d.rivals ?? []);
        ctx.fillStyle = side ? colors.accent : colors.ink;
        if (side) bar(L - e, L, 0, T);
        else bar(0, e, 0, T);
        for (let i = 0; i < RIVALS; i++) {
          const now = (this.teeth[side][i] += ((meet ? 0 : teeth[i]) - this.teeth[side][i]) * 0.3);
          const len = now * TOOTH * L;
          const x = PLACE[i] * tw + 1;
          if (len < 0.5) continue;
          if (side) bar(L - e - len, L - e + 1, x, tw - 2);
          else bar(e - 1, e + len, x, tw - 2);
        }
        this.moves(ctx, d.path ?? [], side, e, L, T, tall, side && !tall ? edge : 0, side ? colors.ink : colors.paper, font);
      });
      if (meet) return;
      // すき間の数字: すき間に合わせて伸び縮みする
      const pad = 12;
      const reach = TOOTH * L;
      const a = ends[0] + reach * 0.75 + pad;
      const z = L - ends[1] - reach * 0.75 - pad;
      const text = seen.toLocaleString();
      const label = 24;
      const box = tall ? { x: 16, w: w - 32, h: Math.min(w * 0.62, Math.max(14, z - a - label)) } : { x: a, w: Math.max(40, z - a), h: Math.min(h * 0.56, 190) };
      const y = tall ? (a + z - box.h - label) / 2 : (h - box.h - label) / 2;
      ctx.fillStyle = colors.paper;
      ctx.fillRect(box.x - 6, y - 6, box.w + 12, box.h + label + 8);
      this.stretch(ctx, text, box.x, y, box.w, box.h, font, colors.ink);
      at = { x: box.x, y: y + box.h + 5 };
    });
    return at;
  }

  // 壁の中の手: 端（崩した状態・揃った状態）の側から並べ、壁の中に収まる分だけ。壁より多いときは新しい方（壁の先）を見せる
  private moves(ctx: CanvasRenderingContext2D, path: readonly number[], side: number, e: number, L: number, T: number, tall: boolean, edge: number, color: string, font: string): void {
    // 広い画面では手も大きく
    const k0 = Math.min(1.8, Math.max(1, T / (tall ? 520 : 330)));
    const head = tall ? 34 : 6 + edge; // 札・画面の端の切り欠きの分
    const cell = tall ? { along: 38 * k0, across: T / 7 } : { along: 54 * k0, across: 44 * k0 };
    const top = tall ? 0 : 34;
    const per = tall ? 7 : Math.max(1, Math.floor((T - top - 8) / cell.across));
    const lines = Math.floor((e - head - 4) / cell.along);
    if (lines < 1 || !path.length) return;
    const total = Math.ceil(path.length / per);
    const skip = Math.max(0, total - lines) * per;
    ctx.font = `400 ${Math.round(25 * k0)}px ${font}`;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // path は端から壁の先へ。後ろからの壁は、下（右）から上（左）へ・右から左へ並べて、読む向きが時刻の順になるように
    for (let j = skip; j < path.length; j++) {
      const k = j - skip;
      const line = Math.floor(k / per);
      const along = head + (line + 0.5) * cell.along;
      const n = side ? per - 1 - (k % per) : k % per;
      const across = top + (n + 0.5) * cell.across;
      const a = side ? L - along : along;
      ctx.fillText(MOVE_NAMES[path[j]] ?? "", tall ? across : a, tall ? a : across);
    }
  }

  // 四角いっぱいに文字を伸ばす
  private stretch(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, font: string, color: string): void {
    ctx.font = `400 100px ${font}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    // 数字の幅はそろっていないので、桁の並びごとに測る（同じ並びは覚えておく）
    let m = this.widths.get(text);
    if (!m) {
      const t = ctx.measureText(text);
      m = { w: t.width, a: t.actualBoundingBoxAscent, d: t.actualBoundingBoxDescent };
      if (this.widths.size > 200) this.widths.clear();
      this.widths.set(text, m);
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(w / m.w, h / (m.a + m.d));
    ctx.fillStyle = color;
    ctx.fillText(text, 0, m.a);
    ctx.restore();
  }
}
