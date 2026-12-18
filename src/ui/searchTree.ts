// 止めた後の画面の「探索の木」（2026-12 のデザインの一新）: 精密解析の解き直しの仮説を、前向きは左下（崩した状態）から、後ろ向きは右上（揃った状態）から
// 伸びる木で描く。知らせ（SearchShow の DirShow.tree）はコストのよい仮説の最近の手の節だけなので、前の知らせと突き合わせて木を育てる:
// 新しい節は親の先に置き（一度置いた所は動かさない）、知らせから消えた節は落とした枝として薄くして消す。一番よい仮説の道は手の名前つきで太く。
// 描くのは canvas。1 回 2ms 以下（drawTimed に数える）
import { MOVE_NAMES } from "../cube/model";
import type { DirShow } from "../vision/showProtocol";
import { type Size, drawTimed, fitCanvas } from "./stopDraw";

const FADE_MS = 1600; // 落とした枝が消えるまで
const MAX_NODES = 700; // 持っておく節の上限（古い落とした枝から捨てる）
const STEP = 1; // 1 手の長さ（木の座標）
const SPREAD = 0.55; // 兄弟の節の広がり（親から離れるほど狭く）

interface TNode {
  id: number;
  parent: number;
  move: number;
  x: number;
  y: number;
  depth: number; // 根からの深さ（広がりを狭めるため）
  near: boolean;
  best: boolean;
  alive: boolean;
  goneAt: number;
  wig: number; // うねりの向きと強さ（-1〜1）
}

// 片方の向きの木
export class TreeSide {
  readonly nodes = new Map<number, TNode>();
  private tip: [number, number];
  private kids = new Map<number, number>(); // 親ごとの子の数（兄弟の並び）
  bestLeaf: TNode | null = null;
  bestPath: TNode[] = [];

  // root: 根の場所、dir: 伸びる向き（単位ベクトル）
  constructor(
    readonly root: [number, number],
    readonly dir: [number, number],
  ) {
    this.tip = [...root];
  }

  update(d: DirShow | null | undefined, now: number): void {
    const tree = d?.tree;
    if (!tree) return;
    const seen = new Set<number>();
    const [dx, dy] = this.dir;
    // 一番よい仮説の節: 先頭から、親が次の節になっている間
    const best = new Set<number>();
    for (let i = 0; i < tree.length; i += 4) {
      best.add(tree[i]);
      if (i + 4 >= tree.length || tree[i + 1] !== tree[i + 4]) break;
    }
    // 親から先に置く（知らせの並びは仮説ごとに葉から根へ。ほかの仮説の節が親のこともあるので、置ける節から順に）
    let pending: number[] = [];
    for (let i = 0; i < tree.length; i += 4) pending.push(i);
    while (pending.length) {
      const rest: number[] = [];
      for (const i of pending) {
        const parent = tree[i + 1];
        const inMsg = parent >= 0 && !this.nodes.has(parent) && pending.some((j) => tree[j] === parent);
        if (inMsg) rest.push(i);
        else this.place(tree, i, seen, best);
      }
      // 親子が輪になっている（あり得ない）ときは残りを根として置く
      if (rest.length === pending.length) {
        for (const i of rest) this.place(tree, i, seen, best, true);
        break;
      }
      pending = rest;
    }
    for (const n of this.nodes.values())
      if (!seen.has(n.id) && n.alive) {
        n.alive = false;
        n.best = false;
        n.goneAt = now;
      }
    // 古い落とした枝から捨てる
    for (const n of [...this.nodes.values()]) if (!n.alive && now - n.goneAt > FADE_MS) this.nodes.delete(n.id);
    if (this.nodes.size > MAX_NODES) {
      const dead = [...this.nodes.values()].filter((n) => !n.alive).sort((a, b) => a.goneAt - b.goneAt);
      for (const n of dead.slice(0, this.nodes.size - MAX_NODES)) this.nodes.delete(n.id);
    }
    // 一番よい道（根から葉へ）
    this.bestPath = [...this.nodes.values()].filter((n) => n.best).sort((a, b) => a.depth - b.depth || this.distance(a) - this.distance(b));
    this.bestLeaf = this.bestPath[this.bestPath.length - 1] ?? null;
    // 幹の先は一番よい道の始まりに寄せる
    if (this.bestPath[0]) this.tip = [this.bestPath[0].x - dx * STEP * 0.6, this.bestPath[0].y - dy * STEP * 0.6];
  }

  private place(tree: number[], i: number, seen: Set<number>, best: Set<number>, asRoot = false): void {
    const [dx, dy] = this.dir;
    const [px, py] = [-dy, dx]; // 横の向き
    const id = tree[i];
    const parent = tree[i + 1];
    seen.add(id);
    let n = this.nodes.get(id);
    if (!n) {
      const p = parent >= 0 && !asRoot ? this.nodes.get(parent) : undefined;
      let x: number;
      let y: number;
      let depth: number;
      if (p) {
        const k = this.kids.get(parent) ?? 0;
        this.kids.set(parent, k + 1);
        // 兄弟は親の先に、左右へ交互に開く
        const side = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2);
        const spread = SPREAD / Math.sqrt(1 + p.depth * 0.25);
        x = p.x + dx * STEP + px * side * spread;
        y = p.y + dy * STEP + py * side * spread;
        depth = p.depth + 1;
      } else {
        // 親が窓の外（古い手）: 幹の先に置く
        this.tip = [this.tip[0] + dx * STEP * 0.6, this.tip[1] + dy * STEP * 0.6];
        [x, y] = this.tip;
        depth = 0;
      }
      n = { id, parent, move: tree[i + 2], x, y, depth, near: false, best: false, alive: true, goneAt: 0, wig: Math.sin(id * 12.9898) };
      this.nodes.set(id, n);
    }
    n.alive = true;
    n.near = tree[i + 3] === 1;
    n.best = best.has(id);
  }

  private distance(n: TNode): number {
    return (n.x - this.root[0]) * this.dir[0] + (n.y - this.root[1]) * this.dir[1];
  }

  // 根から幹の先までの道（一番よい道の始まりまで）
  trunk(): [number, number] {
    return this.bestPath[0] ? [this.bestPath[0].x, this.bestPath[0].y] : this.tip;
  }
}

export interface TreeColors {
  ink: string; // 一番よい道
  faint: string; // ふつうの枝（rgba）
  accent: string; // 今の葉・つないだ所
  label: string; // 手の名前
}

// 木の座標を画面に収める（なめらかに追う）
export class TreeView {
  private box: [number, number, number, number] | null = null;

  fit(sides: TreeSide[], w: number, h: number): { s: number; ox: number; oy: number } {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (x: number, y: number) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    for (const s of sides) {
      add(...s.root);
      for (const n of s.nodes.values()) add(n.x, n.y);
    }
    const goal: [number, number, number, number] = [x0 - 1, y0 - 1, x1 + 1, y1 + 1];
    if (!this.box) this.box = goal;
    else this.box = this.box.map((v, i) => v + (goal[i] - v) * 0.25) as [number, number, number, number];
    const [a, b, c, d] = this.box;
    const s = Math.min(w / Math.max(1, c - a), h / Math.max(1, d - b));
    return { s, ox: (w - (c - a) * s) / 2 - a * s, oy: (h - (d - b) * s) / 2 - b * s };
  }
}

// 木を描く。meet: 前後がつながった
export function drawTree(canvas: HTMLCanvasElement, size: Size, view: TreeView, sides: TreeSide[], colors: TreeColors, meet: boolean, now: number): void {
  drawTimed(() => {
    const f = fitCanvas(canvas, size);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    const { s, ox, oy } = view.fit(sides, w, h);
    const X = (x: number) => ox + x * s;
    const Y = (y: number) => oy + y * s;
    // うねる線（2 次の曲線。曲がりは節ごとの wig で）
    const curve = (ax: number, ay: number, bx: number, by: number, wig: number) => {
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const nx = -(by - ay);
      const ny = bx - ax;
      ctx.moveTo(X(ax), Y(ay));
      ctx.quadraticCurveTo(X(mx + nx * 0.28 * wig), Y(my + ny * 0.28 * wig), X(bx), Y(by));
    };
    for (const side of sides) {
      // 落とした枝・ふつうの枝（細く薄く）
      ctx.lineCap = "round";
      ctx.strokeStyle = colors.faint;
      for (const pass of [0, 1]) {
        ctx.beginPath();
        for (const n of side.nodes.values()) {
          if (n.best) continue;
          const p = side.nodes.get(n.parent);
          const fade = n.alive ? 1 : Math.max(0, 1 - (now - n.goneAt) / FADE_MS);
          if ((pass === 0) !== (!n.alive || !n.near)) continue;
          if (fade <= 0) continue;
          const [ax, ay] = p ? [p.x, p.y] : side.trunk();
          curve(ax, ay, n.x, n.y, n.wig);
        }
        ctx.globalAlpha = pass === 0 ? 0.35 : 0.9;
        ctx.lineWidth = pass === 0 ? 0.8 : 1.3;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // 幹と一番よい道（太く）
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      const [tx, ty] = side.trunk();
      curve(side.root[0], side.root[1], tx, ty, 0.15);
      let prev: [number, number] = [tx, ty];
      for (const n of side.bestPath) {
        curve(prev[0], prev[1], n.x, n.y, n.wig * 0.5);
        prev = [n.x, n.y];
      }
      ctx.stroke();
      // 根の点
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.arc(X(side.root[0]), Y(side.root[1]), 4, 0, Math.PI * 2);
      ctx.fill();
      // 手の名前（一番よい道）
      ctx.font = "700 10px ui-monospace, monospace";
      ctx.fillStyle = colors.label;
      ctx.textAlign = "center";
      for (const n of side.bestPath) ctx.fillText(MOVE_NAMES[n.move] ?? "", X(n.x) + 9, Y(n.y) - 6);
      // 今の葉
      const leaf = side.bestLeaf;
      if (leaf) {
        ctx.fillStyle = colors.accent;
        ctx.beginPath();
        ctx.arc(X(leaf.x), Y(leaf.y), meet ? 6 : 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // つながった: 前後の葉を結ぶ
    if (meet && sides.length === 2 && sides[0].bestLeaf && sides[1].bestLeaf) {
      const a = sides[0].bestLeaf;
      const b = sides[1].bestLeaf;
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      curve(a.x, a.y, b.x, b.y, 0.2);
      ctx.stroke();
    }
  });
}
