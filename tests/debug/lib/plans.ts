// 手順が決まったテスト動画の「手順のセット」（scripts/real/plans/*.json）を作る。
// 解く手順は CFOP の形: 持ち替え（白を下）→ クロス → F2L 4 つ → OLL → PLL。よく使われる手順（src/cube/algorithms.ts）を、
// F2L はそれぞれ別のスロットに入るように、前後で同じ面が続かないように選ぶ。スクランブルは「解く手順を逆に回した状態」を
// cubing.js のソルバーで解いた手順の逆（20 手ほど）。だから解く手順を書いたとおりに回すと必ず揃い、途中の段（クロス・F2L・OLL）も
// 本当に揃っていく（あとの段の手順は前の段を崩さない）。
// 手はキューブ固定（スクランブルを白上・緑前で持ったときの面）の 18 手で持つ（持ち替え・ワイド・中層は toCenterMoves で直す）。
import { F2L, OLL, PLL, toCenterMoves } from "../../../src/cube/algorithms";
import { type CubeState, MOVE_NAMES, applyMoves, faceletGeometry, invertMoves, moveFace, parseMoves, solvedState, statesEqual } from "../../../src/cube/model";

export interface PlanStep {
  name: string; // クロス・F2L 1…・OLL・PLL・最後の U
  written: string; // 持ち方基準の書き方（持ち替え・ワイド・中層を含む）
}
export interface Plan {
  id: string;
  kind: string; // ふつう・速め・指
  scramble: string; // キューブ固定・白上・緑前
  hold: string; // 解き始めの持ち替え（z2 = 白を下・緑は前のまま）
  steps: PlanStep[];
  solution: string; // 解く手順をキューブ固定の 18 手に直したもの（正解の手順）
  moves: number; // solution の手数
}

// 再現できる乱数
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

// 解き始めの持ち方（クロスが下）での、手で崩れたピースの場所
type Spot = "U" | "FR" | "FL" | "BR" | "BL" | "other";
function spotOf(x: number, y: number, z: number): Spot {
  if (y === 1) return "U";
  if (x !== 0 && z !== 0) return `${z > 0 ? "F" : "B"}${x > 0 ? "R" : "L"}` as Spot;
  return "other";
}
export function disturbed(moves: number[]): Set<Spot> {
  const s = applyMoves(solvedState(), moves);
  const out = new Set<Spot>();
  for (let f = 0; f < 54; f++)
    if (s[f] !== Math.floor(f / 9)) {
      const p = faceletGeometry(f).pos;
      out.add(spotOf(p[0], p[1], p[2]));
    }
  return out;
}
// 持ち替えの合計が元に戻る（手順の後も同じ持ち方）
const netSame = (alg: string) => {
  const tail = toCenterMoves(`${alg} R F U`).slice(-3);
  return tail.join() === parseMoves("R F U").join();
};
const hasWide = (alg: string) => /[rludfbMESxyz]|w/.test(alg);
const topKept = (s: CubeState) => [0, 1, 2, 3, 4, 5, 6, 7, 8].every((i) => s[i] === 0);

// F2L の手順（FR のスロット。持ち替え・ワイドのないもの）・OLL・PLL（持ち方が戻るもの）
const F2L_FR = F2L.filter((a) => !hasWide(a) && [...disturbed(toCenterMoves(a))].every((s) => s === "U" || s === "FR"));
// 左右の鏡（R ↔ L・向きを逆に）: FL のスロットに持ち替えなしで入れる手順（L' U' L など）
export const mirrorLR = (alg: string) =>
  alg
    .split(" ")
    .map((t) => {
      const f = t[0] === "R" ? "L" : t[0] === "L" ? "R" : t[0];
      const rest = t.slice(1);
      return f + (rest === "2" ? "2" : rest === "'" ? "" : "'");
    })
    .join(" ");
const F2L_FL = F2L_FR.map(mirrorLR);
const OLL_OK = OLL.filter((a) => netSame(a) && [...disturbed(toCenterMoves(a))].every((s) => s === "U"));
const PLL_OK = PLL.filter((a) => netSame(a) && topKept(applyMoves(solvedState(), toCenterMoves(a))) && [...disturbed(toCenterMoves(a))].every((s) => s === "U"));
export const ALGS = { F2L_FR, F2L_FL, OLL_OK, PLL_OK };

const AUF = ["", "U", "U'", "U2"];
const SLOTS: Spot[] = ["FR", "FL", "BR", "BL"];

// 解く手順（持ち方基準）を作る。wide: OLL・PLL にワイド・中層の手順も使う
// used: セットの中で使った OLL・PLL（同じものが続かないように、まだ使っていないものから選ぶ）
export function makeSolution(r: () => number, wide: boolean, used = new Set<string>()): PlanStep[] {
  const steps: PlanStep[] = [];
  let written = "";
  const movesOf = (w: string) => (w.trim() ? toCenterMoves(w) : []);
  // 前の手と同じ面で始まらない（続けて回すと 1 つの手にまとまる）
  const fits = (w: string) => {
    const prev = movesOf(written);
    const next = movesOf(`${written} ${w}`).slice(prev.length);
    if (!next.length) return null;
    if (prev.length && moveFace(prev[prev.length - 1]) === moveFace(next[0])) return null;
    for (let i = 1; i < next.length; i++) if (moveFace(next[i - 1]) === moveFace(next[i])) return null;
    return next;
  };
  const add = (name: string, w: string) => {
    steps.push({ name, written: w });
    written = `${written} ${w}`.trim();
  };
  // クロス: 6〜8 手（同じ面・同じ軸の 3 連続なし。U は少なめ）
  const faces = ["F", "R", "L", "B", "D", "F", "R", "L", "B", "D", "U"];
  const axis = (f: string) => "UDRLFB".indexOf(f) >> 1;
  const n = 6 + Math.floor(r() * 3);
  const cross: string[] = [];
  while (cross.length < n) {
    const f = pick(r, faces);
    const a = cross.map((m) => m[0]);
    if (a.length && a[a.length - 1] === f) continue;
    if (a.length >= 2 && axis(a[a.length - 1]) === axis(f) && axis(a[a.length - 2]) === axis(f)) continue;
    if (a.length >= 1 && axis(a[a.length - 1]) === axis(f) && "UDRLFB".indexOf(f) < "UDRLFB".indexOf(a[a.length - 1])) continue; // R L は書くが L R は書かない
    cross.push(f + pick(r, ["", "'", "2"]));
  }
  add("クロス", cross.join(" "));
  // F2L: 4 つのスロット。人と同じく、持ち替えなしで入れられるスロット（手前の右・左）があればそこへ、なければ y で持ち替えて。
  // その手順で崩れるのは入れるスロットと上の段だけ（ほかのスロットは崩さない）
  const left = new Set<Spot>(SLOTS);
  for (let i = 0; i < 4; i++) {
    const cands = (rots: string[]) => {
      const out: { w: string; slot: Spot }[] = [];
      for (const rot of rots)
        for (const auf of AUF)
          for (const alg of [...F2L_FR, ...F2L_FL]) {
            const w = [rot, auf, alg].filter(Boolean).join(" ");
            const mv = fits(w);
            if (!mv) continue;
            const d = [...disturbed(mv)].filter((s) => s !== "U");
            if (d.length === 1 && left.has(d[0])) out.push({ w, slot: d[0] });
          }
      return out;
    };
    let c = r() < 0.8 ? cands([""]) : [];
    if (!c.length) c = cands(["y", "y'", "y2"]);
    if (!c.length) throw new Error("F2L の候補がない");
    const got = pick(r, c);
    left.delete(got.slot);
    add(`F2L ${i + 1}`, got.w);
  }
  // OLL・PLL（前に U を合わせる）・最後の U
  const ll = (name: string, list: string[]) => {
    const all = list.filter((a) => wide || !hasWide(a));
    const fresh = all.filter((a) => !used.has(a));
    for (let k = 0; k < 100; k++) {
      const alg = pick(r, k < 50 && fresh.length ? fresh : all);
      const w = [pick(r, AUF), alg].filter(Boolean).join(" ");
      if (fits(w)) {
        used.add(alg);
        return add(name, w);
      }
    }
    throw new Error(`${name} の候補がない`);
  };
  ll("OLL", OLL_OK);
  ll("PLL", PLL_OK);
  for (let k = 0; k < 10; k++) {
    const w = pick(r, ["U", "U'", "U2"]);
    if (fits(w)) {
      add("最後の U", w);
      break;
    }
  }
  return steps;
}

// 持ち替え（z2）を足した解く手順全体をキューブ固定の 18 手に
export function solutionMoves(hold: string, steps: PlanStep[]): number[] {
  return toCenterMoves(`${hold} ${steps.map((s) => s.written).join(" ")}`);
}

// スクランブル: 解く手順の逆の状態を cubing.js のソルバーで解いた手順の逆（キューブ固定・白上・緑前）
export async function scrambleFor(solution: number[]): Promise<number[]> {
  const { cube3x3x3 } = await import("cubing/puzzles");
  const { experimentalSolve3x3x3IgnoringCenters, setSearchDebug } = await import("cubing/search");
  const { Alg } = await import("cubing/alg");
  setSearchDebug({ scramblePrefetchLevel: "none", logPerf: false });
  const kp = await cube3x3x3.kpuzzle();
  const target = invertMoves(solution);
  const pattern = kp.defaultPattern().applyAlg(new Alg(target.map((m) => MOVE_NAMES[m]).join(" ")));
  const solve = parseMoves((await experimentalSolve3x3x3IgnoringCenters(pattern)).toString());
  const scramble = invertMoves(solve);
  if (!statesEqual(applyMoves(solvedState(), scramble), applyMoves(solvedState(), target))) throw new Error("スクランブルが合わない");
  return scramble;
}

export async function makePlan(id: string, kind: string, seed: number, used = new Set<string>()): Promise<Plan> {
  const r = rng(Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b));
  const hold = "z2";
  const steps = makeSolution(r, kind === "速め", used);
  const sol = solutionMoves(hold, steps);
  const scramble = await scrambleFor(sol);
  return { id, kind, scramble: scramble.map((m) => MOVE_NAMES[m]).join(" "), hold, steps, solution: sol.map((m) => MOVE_NAMES[m]).join(" "), moves: sol.length };
}
