// 「マーカーを先に読む」（docs/roadmap.md の「認識: マーカーを先に読む」M1）の伸びしろ: 面が組み立てられないフレームに、読めたマーカーが
// どれだけあり、直前に面の組めたフレームがどれだけ近いか。面の組めたフレームで、組み立てで捨てたマーカーと、姿勢から見て見えているはずなのに
// ID が読めていないマスの数。読みには行かない（読みに行くのは M2）。
//   1. realVideo の REAL_FUNNEL=ファイル（src/vision/arucoFrame.ts の idFunnel。ライブ L と精密解析 R の両方が 1 つのファイルに入る）
//   2. MF_DIR=フォルダ MF_SETS="名前:認識の記録:正解,…"（MF_DIR からの相対。正解は buildTruth の truth/*.ref.json）
//      MF_SOLVE="名前=秒,…"（回し始めの判定。これより後の最初の手の回し始め〜最後の手の回し終わりをソルブ中）・MF_TAGS=L,R・
//      MF_ANGLE=70（見えているはずの面: 面の法線とカメラへの向きの角度がこれ未満）・MF_OUT=ファイル（材料ごとの数を JSON で）
//      npx vitest run -c vitest.debug.config.ts tests/debug/markerFirst.debug.test.ts --silent=false
// 名前の "_" より後ろ（orig・5000k など）を条件として、条件 × 設定（L・R）ごとに合わせた表も出す。
// 読みの正しさは idFunnel と同じ（lib/funnelTruth.ts）。面が 0 のフレームの単独のマーカーは近くにほかの読みがないので「分からない」が多い。
// 分からないものは正しいことにしない（正しい割合は分かったものの中で、分からない数は別に出す）。
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { NORMAL } from "../../src/cube/model";
import type { Mat3 } from "../../src/vision/homography";
import type { FunnelFrame } from "../../src/vision/arucoFrame";
import { FocalTracker, latticePoint } from "../../src/vision/pose";
import type { RefineResult } from "../../src/vision/refine";
import { type Verdict, median, nearVerdict, truthAt } from "./lib/funnelTruth";

interface RecDump {
  start: number[];
  size?: [number, number];
  frames: FunnelFrame[];
}

type VC = { ok: number; bad: number; unk: number };
const vc = (): VC => ({ ok: 0, bad: 0, unk: 0 });
const addV = (x: VC, v: Verdict, n = 1) => {
  if (v === "ok") x.ok += n;
  else if (v === "bad") x.bad += n;
  else x.unk += n;
};

// 面 0 のフレームの数（全部・組み立てで面ができなかったものだけ）
interface Zero {
  n: number;
  marks: number[]; // 組み立ての前に読めたマーカーの数 0・1・2・3 以上
  stick: number[]; // 同じ、ステッカー（同じ ID のまとまり）の数
  gap: number[]; // 直前に面が組めたフレームからの時間 ≤50・≤100・≤250・それより前（なしも）
  gapMarked: number[]; // マーカー 1 個以上のフレームだけの gap
  foot: number; // 足場のあるフレーム: 面 0・マーカー 1 個以上・直前 100ms 以内に面あり
  footMarks: number;
  footStick: number;
  footV: VC; // 足場のあるフレームのステッカーの読みの正しさ
}
const newZero = (): Zero => ({ n: 0, marks: [0, 0, 0, 0], stick: [0, 0, 0, 0], gap: [0, 0, 0, 0], gapMarked: [0, 0, 0, 0], foot: 0, footMarks: 0, footStick: 0, footV: vc() });
function mergeZero(a: Zero, b: Zero, out: Zero): void {
  for (const s of [a, b]) {
    for (const k of ["n", "foot", "footMarks", "footStick"] as const) out[k] += s[k];
    for (const k of ["marks", "stick", "gap", "gapMarked"] as const) s[k].forEach((v, i) => (out[k][i] += v));
    for (const q of ["ok", "bad", "unk"] as const) out.footV[q] += s.footV[q];
  }
}
interface Stats {
  frames: number; // ソルブ中のフレーム
  faces: number[]; // 組み立てた面（1 列・1 枚でない）の数 0・1・2・3 以上
  zeroWhy: Record<string, number>; // 面 0 のフレームの理由（組めなかった・面の割り当ての入れ替わり・正面なし・62°）
  zero: Zero; // 面 0 のフレーム全部
  unbuilt: Zero; // そのうち組み立てで面ができなかったもの（組んだ面を面の割り当ての入れ替わり・正面なし・62° で捨てたものを除く）
  faceFrames: number; // 面 1 つ以上のフレーム
  drop: Record<string, { st: number; mk: number; v: VC }>; // 面 1 つ以上のフレームで捨てたマーカー（理由ごと: ステッカー・マーカー・正しさ）
  pose: number; // 面 1 つ以上で姿勢が出たフレーム
  unreadIn: number; // 組めた面の中の ID のないマス
  expFaces: number; // 組めていないがカメラを向いている面（画像の中にマスがあるもの）
  expCells: number; // そのマス（画像の中）
  expDet: number; // そのマスに、組み立ての前に読めたが面に入らなかったステッカーがあった
  expDetV: VC;
}
const newStats = (): Stats => ({
  frames: 0,
  faces: [0, 0, 0, 0],
  zeroWhy: {},
  zero: newZero(),
  unbuilt: newZero(),
  faceFrames: 0,
  drop: {},
  pose: 0,
  unreadIn: 0,
  expFaces: 0,
  expCells: 0,
  expDet: 0,
  expDetV: vc(),
});
function merge(a: Stats, b: Stats): Stats {
  const out = newStats();
  for (const s of [a, b]) {
    for (const k of ["frames", "faceFrames", "pose", "unreadIn", "expFaces", "expCells", "expDet"] as const) out[k] += s[k];
    s.faces.forEach((v, i) => (out.faces[i] += v));
    for (const [k, v] of Object.entries(s.zeroWhy)) out.zeroWhy[k] = (out.zeroWhy[k] ?? 0) + v;
    for (const q of ["ok", "bad", "unk"] as const) out.expDetV[q] += s.expDetV[q];
    for (const [k, v] of Object.entries(s.drop)) {
      const d = (out.drop[k] ??= { st: 0, mk: 0, v: vc() });
      d.st += v.st;
      d.mk += v.mk;
      for (const q of ["ok", "bad", "unk"] as const) d.v[q] += v.v[q];
    }
  }
  mergeZero(a.zero, b.zero, out.zero);
  mergeZero(a.unbuilt, b.unbuilt, out.unbuilt);
  return out;
}

const bucket3 = (n: number) => Math.min(3, n);
const gapBucket = (ms: number) => (ms <= 50 ? 0 : ms <= 100 ? 1 : ms <= 250 ? 2 : 3);
const REASON: Record<string, string> = {
  color: "写った色が ID と合わない",
  quad: "4 個の配置で位置が決まらない",
  noface: "面にならない",
  cell: "同じマスのほかの ID に負けた",
  partial: "1 列・1 枚の面しかない",
  "partial-slot": "1 列・1 枚の面がスロットに当たらない",
  noslot: "面がスロットに当たらない",
  layout: "真ん中が決まらない",
  vote: "真ん中の票が食い違う",
  "?": "（面に入らなかった・その他）",
  none: "理由なし（面に入らなかった）",
  dedupe: "同じステッカーを 1 か所に",
};

// 画像処理の座標系（x 右・y 下・z 奥）とアプリのカメラフレーム（pose.ts の flip）
const flip = (v: number[]) => [v[0], -v[1], -v[2]];
const mulV = (R: number[], v: number[]) => [0, 1, 2].map((i) => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2]);
function inQuad(p: [number, number], q: [number, number][]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (c === 0) continue;
    const s = Math.sign(c);
    if (!sign) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function measure(rec: RecDump, frames: FunnelFrame[], res: RefineResult & { startState?: number[] }, solveFrom: number, angleDeg: number): Stats {
  const st = newStats();
  const truth = truthAt(Uint8Array.from(res.startState ?? rec.start), res);
  const first = res.moves.find((m) => m.start >= solveFrom);
  const s0 = first?.start ?? Infinity;
  const s1 = res.moves[res.moves.length - 1]?.end ?? -Infinity;
  const [W, H] = rec.size ?? [1280, 720];
  const focal = new FocalTracker();
  const cosMax = Math.cos((angleDeg * Math.PI) / 180);
  let lastFaceT = -Infinity;
  for (const fr of frames) {
    const full = fr.faces.filter((f) => !f.held);
    const nf = full.length;
    // 姿勢（本体の Worker と同じ: 映像ごとの FocalTracker を時刻の順に。誤差の大きい姿勢は使わない）
    const pose = nf && full.every((f) => f.H) ? focal.estimate(fr.faces.map((f) => ({ slot: f.slot, H: f.H as unknown as Mat3, rot: 0, held: f.held })), W, H) : null;
    const inSolve = fr.t >= s0 && fr.t <= s1;
    const gap = fr.t - lastFaceT;
    if (nf) lastFaceT = fr.t;
    if (!inSolve) continue;
    st.frames++;
    st.faces[bucket3(nf)]++;
    const detN = fr.detN ?? fr.det.map(() => 1);
    const marks = detN.reduce((a, b) => a + b, 0);
    const cands = truth(fr.t);
    const pitch = (median(fr.det.map((d) => d[3])) || 20) * 2.5;
    const others = fr.det.map(([id, x, y]) => ({ id, x, y }));
    const verdict = (id: number, x: number, y: number): Verdict => (cands.length ? nearVerdict(id, x, y, pitch, others, cands) : "?");
    if (!nf) {
      const why = fr.frame === "slotjump" ? "面の割り当ての入れ替わりで捨てた" : fr.frame === "tilt" ? "正面が 62° より傾く" : fr.frame === "nofront" ? "正面なし" : (fr.built ?? 0) > 0 ? "その他で捨てた" : "組めなかった";
      st.zeroWhy[why] = (st.zeroWhy[why] ?? 0) + 1;
      for (const z of why === "組めなかった" ? [st.zero, st.unbuilt] : [st.zero]) {
        z.n++;
        z.marks[bucket3(marks)]++;
        z.stick[bucket3(fr.det.length)]++;
        z.gap[gapBucket(gap)]++;
        if (marks >= 1) z.gapMarked[gapBucket(gap)]++;
        if (marks >= 1 && gap <= 100) {
          z.foot++;
          z.footMarks += marks;
          z.footStick += fr.det.length;
          for (const [id, x, y] of fr.det) addV(z.footV, verdict(id, x, y));
        }
      }
      continue;
    }
    st.faceFrames++;
    // 組み立てで捨てたマーカー（理由ごと）
    const nOf = new Map(fr.det.map((d, i) => [d[0], detN[i]]));
    const detAt = new Map(fr.det.map((d) => [d[0], d]));
    const faceIds = new Set(fr.faces.flatMap((f) => f.ids.filter((x) => x >= 0)));
    const dropped = new Set<number>();
    const bumpDrop = (key: string, id: number) => {
      const d = detAt.get(id);
      if (!d) return;
      dropped.add(id);
      const e = (st.drop[key] ??= { st: 0, mk: 0, v: vc() });
      e.st++;
      e.mk += nOf.get(id) ?? 1;
      addV(e.v, verdict(id, d[1], d[2]));
    };
    for (const [id, why] of fr.drop) if (!faceIds.has(id)) bumpDrop(why, id);
    for (const id of fr.dedupe) if (!dropped.has(id)) bumpDrop("dedupe", id);
    for (const [id] of fr.det) if (!dropped.has(id) && !faceIds.has(id)) bumpDrop("none", id);
    // 見えているはずなのに ID が読めていないマス（読みには行かない）
    for (const f of full) st.unreadIn += f.ids.filter((x) => x < 0).length;
    if (!pose || pose.err >= Math.max(4, W / 100)) continue;
    st.pose++;
    // R_img = FLIP · R_app · FLIP、t_img = flip(t_app)
    const F = [1, -1, -1];
    const Ri = pose.R.map((v, k) => v * F[Math.floor(k / 3)] * F[k % 3]);
    const ti = flip(pose.t);
    const proj = (p: number[]): [number, number] | null => {
      const X = mulV(Ri, flip(p));
      const Z = X[2] + ti[2];
      if (Z <= 0.1) return null;
      return [W / 2 + (pose.focal * (X[0] + ti[0])) / Z, H / 2 + (pose.focal * (X[1] + ti[1])) / Z];
    };
    const have = new Set(full.map((f) => f.slot));
    const notInFace = fr.det.filter(([id]) => !faceIds.has(id));
    for (let s = 0; s < 6; s++) {
      if (have.has(s)) continue;
      // 面の法線とカメラへの向き（アプリのカメラフレーム: カメラは原点、キューブの中心は pose.t）
      const n = mulV(pose.R, NORMAL[s]);
      const c = mulV(pose.R, NORMAL[s].map((v) => v * 1.5)).map((v, k) => v + pose.t[k]);
      const cos = -(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / Math.hypot(...c);
      if (cos <= cosMax) continue;
      const heldRead = fr.faces.filter((f) => f.held && f.slot === s).reduce((a, f) => a + f.ids.filter((x) => x >= 0).length, 0);
      let cells = 0;
      const quads: [number, number][][] = [];
      for (let k = 0; k < 9; k++) {
        const r = Math.floor(k / 3);
        const cc = k % 3;
        const ctr = proj(latticePoint(s, cc + 0.5, r + 0.5));
        if (!ctr || ctr[0] < 0 || ctr[1] < 0 || ctr[0] > W || ctr[1] > H) continue;
        cells++;
        const q = [proj(latticePoint(s, cc, r)), proj(latticePoint(s, cc + 1, r)), proj(latticePoint(s, cc + 1, r + 1)), proj(latticePoint(s, cc, r + 1))];
        if (q.every(Boolean)) quads.push(q as [number, number][]);
      }
      if (!cells) continue;
      st.expFaces++;
      st.expCells += Math.max(0, cells - heldRead);
      for (const [id, x, y] of notInFace)
        if (quads.some((q) => inQuad([x, y], q))) {
          st.expDet++;
          addV(st.expDetV, verdict(id, x, y));
        }
    }
  }
  return st;
}

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
const dist = (xs: number[]) => {
  const n = xs.reduce((a, b) => a + b, 0);
  return xs.map((x) => pct(x, n)).join(" / ");
};
const vstr = (v: VC) => `正 ${pct(v.ok, v.ok + v.bad)}・分からない ${v.unk}/${v.ok + v.bad + v.unk}`;
function report(name: string, s: Stats): string {
  const L: string[] = [`## ${name}（ソルブ中 ${s.frames} フレーム）`];
  L.push(`1 面の数 0 / 1 / 2 / 3+: ${dist(s.faces)}`);
  L.push(`  面 0 の理由: ${Object.entries(s.zeroWhy).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v, s.faces[0])}`).join("・")}`);
  for (const [label, z] of [["面 0 全部", s.zero], ["組み立てで面ができなかったものだけ", s.unbuilt]] as const) {
    L.push(`  [${label}: ${z.n}（ソルブ中の ${pct(z.n, s.frames)}）]`);
    L.push(`  2 マーカー 0 / 1 / 2 / 3+: ${dist(z.marks)}　ステッカー 0 / 1 / 2 / 3+: ${dist(z.stick)}`);
    L.push(`  3 直前の面から ≤50 / ≤100 / ≤250 / それより前: ${dist(z.gap)}（マーカー 1 個以上のフレームだけ: ${dist(z.gapMarked)}）`);
    L.push(`  4 足場のあるフレーム（マーカー 1+・直前 100ms 以内に面）: ソルブ中の ${pct(z.foot, s.frames)}（${z.foot}）・マーカー平均 ${(z.footMarks / Math.max(1, z.foot)).toFixed(2)}・ステッカー平均 ${(z.footStick / Math.max(1, z.foot)).toFixed(2)}・読み ${vstr(z.footV)}`);
  }
  L.push(`5 面 1+ のフレーム（${s.faceFrames}）で組み立てで捨てた（1 フレームあたり ステッカー・マーカー・正しさ）:`);
  for (const [k, v] of Object.entries(s.drop).sort((a, b) => b[1].mk - a[1].mk))
    L.push(`  ${REASON[k] ?? k}: ${(v.st / Math.max(1, s.faceFrames)).toFixed(2)}・${(v.mk / Math.max(1, s.faceFrames)).toFixed(2)}・${vstr(v.v)}`);
  const tot = Object.values(s.drop).reduce((a, v) => a + v.mk, 0);
  L.push(`  計 マーカー ${(tot / Math.max(1, s.faceFrames)).toFixed(2)}/フレーム`);
  L.push(
    `6 面 1+ で姿勢が出た ${pct(s.pose, s.faceFrames)}: 組めた面の中の ID のないマス ${(s.unreadIn / Math.max(1, s.faceFrames)).toFixed(2)}/フレーム、組めていないがカメラを向いている面 ${(s.expFaces / Math.max(1, s.pose)).toFixed(2)}・そのマス（画像の中）${(s.expCells / Math.max(1, s.pose)).toFixed(2)}/フレーム、そのマスに捨てたステッカーがあった ${(s.expDet / Math.max(1, s.pose)).toFixed(2)}/フレーム（${vstr(s.expDetV)}）`,
  );
  return L.join("\n");
}

it("マーカーを先に読む: 伸びしろ", () => {
  const dir = process.env.MF_DIR ?? ".";
  const sets = (process.env.MF_SETS ?? "").split(",").filter(Boolean);
  if (!sets.length) return;
  const solveFrom = new Map((process.env.MF_SOLVE ?? "").split(",").filter(Boolean).map((x) => x.split("=") as [string, string]).map(([k, v]) => [k, Number(v) * 1000]));
  const tags = (process.env.MF_TAGS ?? "L,R").split(",");
  const angle = Number(process.env.MF_ANGLE ?? 70);
  const per: Record<string, Stats> = {};
  const groups = new Map<string, Stats>();
  for (const set of sets) {
    const [name, recFile, refFile] = set.split(":");
    const rec = JSON.parse(readFileSync(`${dir}/${recFile}`, "utf8")) as RecDump;
    const res = JSON.parse(readFileSync(`${dir}/${refFile}`, "utf8")) as RefineResult & { startState?: number[] };
    const video = name.split("_").slice(0, 2).join("_");
    const cond = name.split("_").slice(2).join("_") || "orig";
    for (const tag of tags) {
      const frames = rec.frames.filter((f) => f.tag === tag).sort((a, b) => a.t - b.t);
      if (!frames.length) continue;
      const s = measure(rec, frames, res, solveFrom.get(video) ?? -Infinity, angle);
      per[`${name}:${tag}`] = s;
      const g = `${cond}:${tag === "L" ? "ライブ" : "精密解析"}`;
      groups.set(g, groups.has(g) ? merge(groups.get(g)!, s) : s);
    }
  }
  for (const [g, s] of groups) console.log(report(g, s));
  if (process.env.MF_PER) for (const [k, s] of Object.entries(per)) console.log(report(k, s));
  if (process.env.MF_OUT) writeFileSync(process.env.MF_OUT, JSON.stringify({ angle, groups: Object.fromEntries(groups), per }, null, 1));
}, 600_000);
