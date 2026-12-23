// 止めた後の画面の「太い道」: 精密解析の解き直しを、崩した状態からの道と揃った状態からの道で描く。道の箱 = 一番よい仮説の手（先が今の手）、
// 横に折れた枝 = ほかの仮説が分かれた所と、その先の手。知らせから消えた枝は、灰色にして × で切る。つながったら 1 本の道になる。
// 縦持ちは下と上、横持ちは左と右から伸びる。道の先の場所 = そこまで追えた時刻なので、間が狭くなるほど答えに近い。
// 描くのは canvas（日本語は DOM。canvas だと初めの 1 回が重い）。1 回 2ms 以下（drawTimed に数える）
import { MOVE_NAMES } from "../cube/model";
import type { DirShow, SearchShow } from "../vision/showProtocol";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

const MIN_ROAD = 0.09; // 道のいちばん短いとき（まだ進んでいない）
const MIN_GAP = 0.12; // つながるまで残す間（前後は同じ所を追い越して探すので）
const FOLLOW = 0.14; // 1 フレームで近づく割合
const BRANCH_MOVES = 3; // 枝に出す手
const KEEP = 14; // 道の先からこれより前で分かれた枝は忘れる（画面の外）
const LANES = [1, -1, 2, -2, 3, -3];
const GREY = "#b9b9b2";
const FLASH_MS = 350;

export interface RoadGoal {
  f: number; // 前からの道の長さ（0〜1）
  b: number; // 後ろからの道の長さ（0〜1）
}

// 道の長さ: 追えた時刻をソルブの長さで割ったもの。合わせて間がなくなるときは同じ割合で縮める。つながったら、つないだ時刻で合わさる
// （端に寄りすぎると片方の道が見えないので 0.3〜0.7）
export function roadGoal(s: SearchShow, startT: number, endT: number): RoadGoal {
  const at = (t: number) => Math.min(1, Math.max(0, (t - startT) / Math.max(1, endT - startT)));
  if (s.meetT !== null) {
    const m = Math.min(0.7, Math.max(0.3, at(s.meetT)));
    return { f: m, b: 1 - m };
  }
  const f = s.f.t === null ? 0 : at(s.f.t);
  const b = s.b.t === null ? 0 : 1 - at(s.b.t);
  const room = 1 - MIN_GAP - 2 * MIN_ROAD;
  const k = Math.min(room, room / Math.max(1e-6, f + b));
  return { f: MIN_ROAD + f * k, b: MIN_ROAD + b * k };
}

export interface Branch {
  keep: number; // 一番よい道の何手目の後で分かれたか
  moves: number[]; // 分かれた後の手（BRANCH_MOVES 手まで）
  lane: number; // 道からの横の位置（±1〜±3）
  born: number;
  goneAt: number | null; // 知らせから消えた時刻
}

// 片方の向きの道: 知らせごとに、一番よい道と枝を前の知らせと突き合わせる
export class RoadSide {
  path: number[] = [];
  readonly branches = new Map<string, Branch>();
  shown = 0; // なめらかに追う手の数
  private last: DirShow | null = null;

  // lanes: 使える横の位置（1 から。横持ちは高さがないので 2 つまで）
  update(d: DirShow, now: number, lanes = 3): void {
    if (d === this.last) return;
    this.last = d;
    this.path = d.path ?? [];
    const seen = new Set<string>();
    for (const [keep, ...moves] of d.rivals ?? []) {
      // 同じ手で向きだけ違う・一番よい道より遅れているだけの仮説は、枝にしない
      if (!moves.length || keep < this.path.length - KEEP) continue;
      const key = `${keep}:${moves[0]}`;
      if (seen.has(key)) continue; // 同じ所で同じ手に分かれた仮説は、コストのよい方だけ
      seen.add(key);
      const old = this.branches.get(key);
      if (old) {
        old.moves = moves.slice(0, BRANCH_MOVES);
        old.goneAt = null;
        continue;
      }
      const lane = this.freeLane(keep, lanes);
      if (lane !== null) this.branches.set(key, { keep, moves: moves.slice(0, BRANCH_MOVES), lane, born: now, goneAt: null });
    }
    for (const [key, b] of this.branches) {
      // 画面の外に流れた・枝だった手が一番よい道になった・道が短くなった
      if (b.keep < this.path.length - KEEP || b.keep > this.path.length || this.path[b.keep] === b.moves[0]) this.branches.delete(key);
      else if (!seen.has(key) && b.goneAt === null) b.goneAt = now;
    }
  }

  // 近くの枝と重ならない横の位置。なければ切れた枝をどかす。それでもなければ null（コストのよい枝から置いているので、描かない）
  private freeLane(keep: number, lanes: number): number | null {
    const can = LANES.filter((l) => Math.abs(l) <= lanes);
    const near = (lane: number) => [...this.branches].filter(([, b]) => b.lane === lane && Math.abs(b.keep - keep) < BRANCH_MOVES);
    for (const lane of can) if (!near(lane).length) return lane;
    for (const lane of can) {
      const on = near(lane);
      if (on.some(([, b]) => b.goneAt === null)) continue;
      for (const [key] of on) this.branches.delete(key);
      return lane;
    }
    return null;
  }
}

export interface RoadColors {
  ink: string;
  paper: string;
  accent: string;
}

export class Road {
  private f = MIN_ROAD;
  private b = MIN_ROAD;
  private stage = "";
  private sides = [new RoadSide(), new RoadSide()];
  private metAt: number | null = null;

  draw(canvas: HTMLCanvasElement, size: Size, s: SearchShow, goal: RoadGoal, font: string, colors: RoadColors, now: number): void {
    drawTimed(() => {
      const c = fitCanvas(canvas, size);
      if (!c) return;
      const { ctx, w, h } = c;
      // 解き直しの段が変わったら道を引き直す
      if (this.stage !== s.stage) {
        this.stage = s.stage;
        this.sides = [new RoadSide(), new RoadSide()];
        this.metAt = null;
      }
      const met = s.meetT !== null;
      if (met) this.metAt ??= now;
      else this.metAt = null;
      const speed = met ? 0.35 : FOLLOW;
      this.f += (goal.f - this.f) * speed;
      this.b += (goal.b - this.b) * speed;

      const tall = h >= w;
      const L = tall ? h : w;
      const T = tall ? w : h;
      const k = Math.min(1.7, Math.max(1, T / (tall ? 460 : 300)));
      const box = 38 * k;
      const step = 50 * k;
      const small = 28 * k;
      const lanes = tall ? 3 : 2;
      const lane = Math.min(58 * k, (T / 2 - small / 2 - (tall ? 5 : 30)) / lanes); // 横持ちは上の札の分も空ける
      // 進む向き a・横 b を画面へ（縦持ちは下から上・横持ちは左から右）
      const px = (a: number, b: number) => (tall ? T / 2 + b : a);
      const py = (a: number, b: number) => (tall ? L - a : T / 2 + b);
      const line = (pts: [number, number][], width: number, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        pts.forEach(([a, b], i) => (i ? ctx.lineTo(px(a, b), py(a, b)) : ctx.moveTo(px(a, b), py(a, b))));
        ctx.stroke();
      };
      const cell = (move: number, a: number, b: number, z: number, bg: string, ink: string) => {
        const x = px(a, b);
        const y = py(a, b);
        ctx.fillStyle = colors.ink;
        ctx.fillRect(x - z / 2 - 3, y - z / 2 - 3, z + 6, z + 6);
        ctx.fillStyle = bg;
        ctx.fillRect(x - z / 2, y - z / 2, z, z);
        ctx.fillStyle = ink;
        ctx.fillText(MOVE_NAMES[move] ?? "", x, y + 1);
      };
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "miter";
      const bigFont = `400 ${Math.round(box * 0.54)}px ${font}`;
      const smallFont = `400 ${Math.round(small * 0.52)}px ${font}`;

      [s.f, s.b].forEach((d, side) => {
        const r = this.sides[side];
        r.update(d, now, lanes);
        // 手が減ったとき・まとめて増えたときも置いていかれないように追う
        r.shown += (r.path.length - r.shown) * (met ? 0.35 : 0.2);
        if (Math.abs(r.path.length - r.shown) > KEEP) r.shown = r.path.length;
        const tip = (side ? this.b : this.f) * L;
        const A = (a: number) => (side ? L - a : a);
        // q 手目の箱の場所（つながったら、合わさった所の両側に半分ずつ）
        const at = (q: number) => tip - (r.shown - q - 0.5) * step;
        // 枝: 線を先に全部、箱はその上に
        for (const pass of met ? [] : [0, 1])
          for (const b of r.branches.values()) {
            const root = b.keep ? at(b.keep - 1) : at(0) - step;
            if (root < -2 * step) continue;
            const x = b.lane * lane;
            const grow = Math.min(1, (now - b.born) / 160);
            const end = root + (b.moves.length - 1) * (small + 9);
            const gone = b.goneAt !== null;
            if (pass === 0) line(grow < 1 ? [[A(root), 0], [A(root), x * grow]] : [[A(root), 0], [A(root), x], [A(end), x]], gone ? 6 : 9, gone ? GREY : colors.ink);
            else if (gone) {
              // 切れた枝: 先に ×
              const cx = px(A(end), x);
              const cy = py(A(end), x);
              const z = 8 * k;
              ctx.strokeStyle = "#85857e";
              ctx.lineWidth = 6;
              ctx.beginPath();
              ctx.moveTo(cx - z, cy - z);
              ctx.lineTo(cx + z, cy + z);
              ctx.moveTo(cx + z, cy - z);
              ctx.lineTo(cx - z, cy + z);
              ctx.stroke();
            } else if (grow >= 1) {
              ctx.font = smallFont;
              b.moves.forEach((m, i) => cell(m, A(root + i * (small + 9)), x, small, colors.paper, colors.ink));
            }
          }
        // 一番よい道
        line([[A(-20), 0], [A(met ? tip + 1 : tip + 6), 0]], 20 * k, colors.ink);
        if (met) line([[A(-20), 0], [A(tip + 1), 0]], 10 * k, colors.accent);
        ctx.font = bigFont;
        for (let q = r.path.length - 1; q >= 0; q--) {
          const a = at(q);
          if (a < -box) break;
          const pop = Math.min(1, Math.max(0, r.shown - q + 0.4)); // 出てくる途中の箱
          if (pop < 0.5) continue;
          const head = q === r.path.length - 1 && !met;
          const lit = met || head;
          cell(r.path[q], A(a), 0, head ? box + 8 : box, lit ? colors.accent : colors.ink, lit ? colors.ink : colors.paper);
        }
      });
      // つながった瞬間に光る
      if (this.metAt !== null && now - this.metAt < FLASH_MS) {
        ctx.globalAlpha = 1 - (now - this.metAt) / FLASH_MS;
        ctx.fillStyle = colors.accent;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;
      }
    });
  }
}
