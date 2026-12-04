// 「マーカーを先に読む」M2（docs/roadmap.md の「認識: マーカーを先に読む」）: 部品（src/aruco/markerFirst.ts）を面を使わずに動かした記録
// （realVideo の REAL_MF2: tests/debug/lib/markerFirstTap.ts）を正解と照らして a〜f を出す。
//   MF2_DIR=フォルダ MF2_SETS="名前:記録:正解,…"（MF2_DIR からの相対。正解は buildTruth の truth/*.ref.json）
//   MF2_SOLVE="IMG_5046=12.88,…"（回し始めの判定。これより後の最初の手の回し始め〜最後の手の回し終わりをソルブ中）・MF2_TAGS=L,R・
//   MF2_VARS=v0,c250,c500,c1000・MF2_OUT=ファイル（JSON）・MF2_PER=1（本ごと）
//   npx vitest run -c vitest.debug.config.ts tests/debug/markerFirst2.debug.test.ts --silent=false
// 正しさ: 部品がマスを決めるので、正解の状態で「そのマスにそのステッカーがいるか」で照らす。格子（前の姿勢を出した面のフレームの
// スロット）とキューブの向きは、その面のフレームの面の ID と正解の状態がいちばん合う 24 通りの向き（3 つ以上・8 割以上が合い、ほかの
// 向きより多い）。決まらなければ「分からない」。正解の状態は lib/funnelTruth.ts の truthAt（回している手の前後どちらか・100ms のずれまで）。
// 名前の "_" より後ろ（orig・5000k など）を条件として、条件 × 設定（L・R）ごとに合わせる。
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { VIEW, applyMove } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { RefineResult } from "../../src/vision/refine";
import { type TruthTab, truthAt } from "./lib/funnelTruth";
import type { MF2Frame, MF2Var } from "./lib/markerFirstTap";

type V = "ok" | "bad" | "?";
type VC = { ok: number; bad: number; unk: number };
const vc = (): VC => ({ ok: 0, bad: 0, unk: 0 });
const addV = (x: VC, v: V, n = 1) => {
  if (v === "ok") x.ok += n;
  else if (v === "bad") x.bad += n;
  else x.unk += n;
};
const addVC = (a: VC, b: VC) => {
  a.ok += b.ok;
  a.bad += b.bad;
  a.unk += b.unk;
};

interface VarStats {
  zRan: number; // 面 0 のフレームで部品が動いた（前の姿勢があった）
  zPose: number; // そのうち姿勢が出た
  zPlacedB: VC; // 面 0: 当てたステッカー（外す確かめの前: 前の姿勢でいちばん近い）
  zPlacedA: VC; // 同じ、確かめの後
  zReadB: VC; // 面 0: ID のないマスを読んだ（確かめの前）
  zReadA: VC;
  z3: number; // 面 0 で、確かめの後に 3 枚以上の置き場所が決まった
  z3ok: number; // そのうち判定できた読みが全部正しい
  zUnbuiltRan: number;
  zUnbuiltPlacedA: VC;
  zUnbuiltReadA: VC;
  z3Unbuilt: number;
  fRan: number;
  fDropB: VC; // 面あり: 組み立てで捨てたマーカーのステッカーを当てた（前）
  fDropA: VC; // 後
  fReadB: VC; // 面あり: 面に ID のないマスを読んだ（前）
  fReadA: VC;
  fReadHas: number; // 読めたが面にもう ID があるマス（数えない）
  fReadUnk: number; // 面との対応が分からない読み
  a: number[]; // 面の姿勢とのマスの中心のずれ（当てはめ直した後）
  a0: number[]; // 前の姿勢のまま
  aBy: Record<string, number[]>; // 姿勢に使ったステッカーの数ごと
  aNo: number; // 面ありで姿勢が出なかった
  b: number[];
  ms: number[];
  msZ: number[];
  msF: number[];
  zWhy: Record<string, number>; // 面 0 の確かめの後で外した理由（マーカー）
  zBad: Record<string, number>; // 面 0 の確かめの後の間違い: その時刻に回している手の層にいたステッカーか
  zBy: Record<string, VC>; // 面 0 の確かめの後の当てたステッカーの正しさ: 姿勢に使ったステッカーの数・前の姿勢（面 / つないだ）ごと
  whyV: Record<string, VC>; // 外したステッカー（理由ごと、最後の姿勢でいちばん近いマス）の正しさ: 面 0 と、面ありの捨てたマーカー
}
const newVar = (): VarStats => ({
  zRan: 0,
  zPose: 0,
  zPlacedB: vc(),
  zPlacedA: vc(),
  zReadB: vc(),
  zReadA: vc(),
  z3: 0,
  z3ok: 0,
  zUnbuiltRan: 0,
  zUnbuiltPlacedA: vc(),
  zUnbuiltReadA: vc(),
  z3Unbuilt: 0,
  fRan: 0,
  fDropB: vc(),
  fDropA: vc(),
  fReadB: vc(),
  fReadA: vc(),
  fReadHas: 0,
  fReadUnk: 0,
  a: [],
  a0: [],
  aBy: {},
  aNo: 0,
  b: [0, 0, 0, 0, 0, 0],
  ms: [],
  msZ: [],
  msF: [],
  zWhy: {},
  zBy: {},
  zBad: {},
  whyV: {},
});
interface Stats {
  frames: number;
  zero: number;
  unbuilt: number;
  face: number;
  vars: Record<string, VarStats>;
  d: Record<string, number>; // 面の中の ID のないマスの理由
  dCells: number;
  dOurs: VC; // 部品の格子で読めた（正しさ）
  dWide: VC; // 広く探して読めた（正しさ）
  dNarrow: VC;
  faceV: VC; // 面の組み立ての ID（今の認識）を同じ判定で照らした正しさ（判定の物差しの基準）
}
const newStats = (): Stats => ({ frames: 0, zero: 0, unbuilt: 0, face: 0, vars: {}, d: {}, dCells: 0, dOurs: vc(), dWide: vc(), dNarrow: vc(), faceV: vc() });
function merge(into: Stats, s: Stats): void {
  for (const k of ["frames", "zero", "unbuilt", "face", "dCells"] as const) into[k] += s[k];
  for (const [k, v] of Object.entries(s.d)) into.d[k] = (into.d[k] ?? 0) + v;
  addVC(into.dOurs, s.dOurs);
  addVC(into.dWide, s.dWide);
  addVC(into.dNarrow, s.dNarrow);
  addVC(into.faceV, s.faceV);
  for (const [name, v] of Object.entries(s.vars)) {
    const t = (into.vars[name] ??= newVar());
    for (const k of ["zRan", "zPose", "z3", "z3ok", "zUnbuiltRan", "z3Unbuilt", "fRan", "fReadHas", "fReadUnk", "aNo"] as const) t[k] += v[k];
    for (const k of ["zPlacedB", "zPlacedA", "zReadB", "zReadA", "zUnbuiltPlacedA", "zUnbuiltReadA", "fDropB", "fDropA", "fReadB", "fReadA"] as const) addVC(t[k], v[k]);
    for (const k of ["a", "a0", "ms", "msZ", "msF"] as const) for (const x of v[k]) t[k].push(x);
    for (const [k, xs] of Object.entries(v.aBy)) for (const x of xs) (t.aBy[k] ??= []).push(x);
    v.b.forEach((x, i) => (t.b[i] += x));
    for (const [k, n] of Object.entries(v.zWhy)) t.zWhy[k] = (t.zWhy[k] ?? 0) + n;
    for (const [k, x] of Object.entries(v.whyV)) addVC((t.whyV[k] ??= vc()), x);
    for (const [k, x] of Object.entries(v.zBy)) addVC((t.zBy[k] ??= vc()), x);
    for (const [k, n] of Object.entries(v.zBad)) t.zBad[k] = (t.zBad[k] ?? 0) + n;
  }
}

// 手ごとの、回している層の facelet（前後の状態でステッカーが変わる facelet と、回した面の真ん中）
function movingSets(start: Uint8Array, res: Pick<RefineResult, "moves">): { start: number; end: number; cells: Set<number> }[] {
  let s = start;
  const out: { start: number; end: number; cells: Set<number> }[] = [];
  for (const m of res.moves) {
    const a = stickerIds(s);
    const s2 = applyMove(s, m.move);
    const b = stickerIds(s2);
    const cells = new Set<number>();
    for (let f = 0; f < 54; f++) if (a[f] !== b[f]) cells.add(f);
    // 回した面の真ん中（向きが変わる）: 動いたマスが 8 枚以上ある面の真ん中
    for (let face = 0; face < 6; face++) {
      let n = 0;
      for (let c = 0; c < 9; c++) if (cells.has(face * 9 + c)) n++;
      if (n >= 8) cells.add(face * 9 + 4);
    }
    out.push({ start: m.start, end: m.end, cells });
    s = s2;
  }
  return out;
}

const q = (xs: number[], p: number) => {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

// 姿勢を出す決まりを後から厳しくして数える（v0 は記録と同じになる。つなぐ変種は、つなぎ方が記録のときの決まりのまま）:
// MF2_MINST=3（姿勢に使ったステッカーがこれより少なければ出さなかったことに）・MF2_NOSLAB=1（1 つの外側の層だけで決めた姿勢も）
const minSt = Number(process.env.MF2_MINST ?? 0);
const noSlab = process.env.MF2_NOSLAB === "1";
function measure(frames: MF2Frame[], start: Uint8Array, res: RefineResult, solveFrom: number, vars: string[]): Stats {
  const st = newStats();
  const truth = truthAt(start, res);
  const moving = movingSets(start, res);
  const first = res.moves.find((m) => m.start >= solveFrom);
  const s0 = first?.start ?? Infinity;
  const s1 = res.moves[res.moves.length - 1]?.end ?? -Infinity;
  // 面のフレームの向き（格子 → キューブの facelet）
  const orientAt = new Map<number, number>();
  for (const fr of frames) {
    if (!fr.nf) continue;
    const cands = truth(fr.t);
    if (!cands.length) continue;
    const reads = fr.faces.filter((f) => !f.held).flatMap((f) => f.ids.map((id, cell) => [f.slot, cell, id] as const).filter((x) => x[2] >= 0));
    if (reads.length < 3) continue;
    const score = (o: number) => reads.filter(([slot, cell, id]) => cands.some((c) => c.at[VIEW[(o * 6 + slot) * 9 + cell]] === id)).length;
    const sc = Array.from({ length: 24 }, (_, o) => score(o));
    const best = Math.max(...sc);
    const o = sc.indexOf(best);
    if (best >= 3 && best >= 0.8 * reads.length && sc.filter((x) => x === best).length === 1) orientAt.set(fr.t, o);
  }
  const verdict = (root: number, id: number, slot: number, cell: number, cands: TruthTab[]): V => {
    const o = orientAt.get(Math.round(root * 10) / 10) ?? orientAt.get(root);
    if (o === undefined || !cands.length) return "?";
    return cands.some((c) => c.at[VIEW[(o * 6 + slot) * 9 + cell]] === id) ? "ok" : "bad";
  };
  // 変種ごとの結果（同じ前の姿勢の変種は same の先から）
  const varOf = (fr: MF2Frame, name: string): MF2Var | null => {
    const v = fr.v[name];
    if (!v) return null;
    if (!v.same) return v;
    const src = fr.v[v.same];
    return { ...src, ...{ same: v.same, root: v.root, age: v.age, faceAge: v.faceAge, own: v.own, reads: v.reads } };
  };
  for (const fr of frames) {
    if (fr.t < s0 || fr.t > s1) continue;
    st.frames++;
    const cands = truth(fr.t);
    const zero = fr.nf === 0;
    const unbuilt = zero && fr.why === "" && fr.built === 0;
    if (zero) st.zero++;
    else st.face++;
    if (unbuilt) st.unbuilt++;
    const faceIds = new Set(fr.faces.flatMap((f) => f.ids.filter((x) => x >= 0)));
    // 基準: 面の組み立ての ID を、そのフレームの向きで同じ判定
    if (!zero)
      for (const f of fr.faces)
        if (!f.held) f.ids.forEach((id, cell) => id >= 0 && addV(st.faceV, verdict(fr.t, id, f.slot, cell, cands)));
    for (const name of vars) {
      const v = varOf(fr, name);
      if (!v) continue;
      if (v.pose && ((minSt && v.st < minSt) || (noSlab && v.slab))) {
        // 姿勢に使ったステッカーが少ない: 姿勢を出さなかったことにする（当てたもの・読んだものを数えない）
        v.pose = false;
        v.placed = v.placed.map((p) => (p[4] ? p : [p[0], p[1], p[2], p[3], "few", p[5]]));
        v.reads = [];
        v.a = undefined;
      }
      const s = (st.vars[name] ??= newVar());
      const vOf = (id: number, slot: number, cell: number) => verdict(v.root, id, slot, cell, cands);
      // ステッカーごと（同じステッカー・マスのマーカーは 1 つ）
      const uniq = (list: (number | string)[][], after: boolean, only?: (id: number) => boolean) => {
        const seen = new Set<string>();
        const out: [number, number, number][] = [];
        for (const p of list) {
          if (after && p[4]) continue;
          const id = p[0] as number;
          if (only && !only(id)) continue;
          const k = `${id}:${p[1]}:${p[2]}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push([id, p[1] as number, p[2] as number]);
        }
        return out;
      };
      s.ms.push(v.ms);
      (zero ? s.msZ : s.msF).push(v.ms);
      if (zero) {
        s.zRan++;
        if (unbuilt) s.zUnbuiltRan++;
        if (v.pose) s.zPose++;
        for (const [id, slot, cell] of uniq(v.first, false)) addV(s.zPlacedB, vOf(id, slot, cell));
        const after = uniq(v.placed, true);
        let allOk = true;
        for (const [id, slot, cell] of after) {
          const x = vOf(id, slot, cell);
          addV(s.zPlacedA, x);
          addV((s.zBy[`${v.st >= 4 ? "4+" : v.st} 枚・${v.own ? "つないだ" : "面"}${v.slab ? "・1 層" : ""}`] ??= vc()), x);
          if (unbuilt) addV(s.zUnbuiltPlacedA, x);
          if (x === "bad") {
            allOk = false;
            const turning = moving.some((m) => m.start <= fr.t + 50 && m.end >= fr.t - 50 && cands.some((c) => m.cells.has(c.where[id])));
            const k = turning ? "回している層（前後 50ms）" : "止まっている";
            s.zBad[k] = (s.zBad[k] ?? 0) + 1;
          }
        }
        if (process.env.MF2_BAD && name === process.env.MF2_BAD) {
          const vs = after.map(([id, slot, cell]) => vOf(id, slot, cell));
          const nb = vs.filter((x) => x === "bad").length;
          if (nb) console.log(`BAD ${fr.t} st=${v.st} mk=${v.mk} own=${v.own} age=${v.age} rms=${v.rms} sh=${v.sh} ok=${vs.filter((x) => x === "ok").length} bad=${nb} unk=${vs.filter((x) => x === "?").length} det=${fr.det.length} ${after.map(([id, sl, c], i) => `${id}@${sl}.${c}${vs[i] === "bad" ? "✗" : ""}`).join(" ")}`);
        }
        if (after.length >= 3) {
          s.z3++;
          if (allOk) s.z3ok++;
          if (unbuilt) s.z3Unbuilt++;
        }
        for (const p of v.placed) if (p[4]) s.zWhy[p[4] as string] = (s.zWhy[p[4] as string] ?? 0) + 1;
        const seenW = new Set<string>();
        for (const p of v.placed) {
          const k = `${p[0]}:${p[1]}:${p[2]}:${p[4]}`;
          if (!p[4] || seenW.has(k)) continue;
          seenW.add(k);
          addV((s.whyV[p[4] as string] ??= vc()), vOf(p[0] as number, p[1] as number, p[2] as number));
        }
        for (const r of v.reads) {
          const x = vOf(r[2] as number, r[0] as number, r[1] as number);
          addV(s.zReadB, x);
          if (!r[3]) {
            addV(s.zReadA, x);
            if (unbuilt) addV(s.zUnbuiltReadA, x);
          }
        }
      } else {
        s.fRan++;
        const dropped = (id: number) => !faceIds.has(id) && fr.det.includes(id);
        for (const [id, slot, cell] of uniq(v.first, false, dropped)) addV(s.fDropB, vOf(id, slot, cell));
        for (const [id, slot, cell] of uniq(v.placed, true, dropped)) addV(s.fDropA, vOf(id, slot, cell));
        for (const r of v.reads) {
          if (r[4] === 1) {
            s.fReadHas++;
            continue;
          }
          if (r[4] === -1) {
            s.fReadUnk++;
            continue;
          }
          if (faceIds.has(r[2] as number) && !r[3]) {
            s.fReadHas++;
            continue;
          }
          const x = vOf(r[2] as number, r[0] as number, r[1] as number);
          addV(s.fReadB, x);
          if (!r[3]) addV(s.fReadA, x);
        }
        if (v.a) {
          s.a.push(...v.a);
          const k = v.st >= 3 ? "3+" : String(v.st);
          (s.aBy[k] ??= []).push(...v.a);
        } else if (!v.pose) s.aNo++;
        if (v.a0) s.a0.push(...v.a0);
        if (v.b) v.b.forEach((x, i) => (s.b[i] += x));
      }
    }
    // d: 面の中の ID のないマスの理由
    if (fr.d) {
      const o = orientAt.get(fr.t);
      for (const [slot, cell, out, layer, skin, narrow, wide, ours, side, motion] of fr.d) {
        st.dCells++;
        const facelet = o === undefined ? -1 : VIEW[(o * 6 + slot) * 9 + cell];
        const turning = facelet >= 0 && moving.some((m) => m.start <= fr.t && m.end >= fr.t && m.cells.has(facelet));
        const why = out
          ? "画像の外"
          : layer || turning
            ? "回している層"
            : skin
              ? [1, 4].includes(Math.floor((cands[0]?.at[facelet] ?? -9) / 9))
                ? "指（肌の色。正解は赤・橙のステッカー）"
                : "指（肌の色）"
              : narrow >= 0
                ? "同じ格子で大きさを合わせ直すと読めた"
                : wide >= 0
                  ? "場所が合っていない（広く探すと読めた）"
                  : motion > 10
                    ? "速い動き（1 フレーム 10px 超）"
                    : side > 0 && side < 10
                      ? "小さい（マーカーの辺 10px 未満）"
                      : "そのほか（ぶれ・圧縮・暗いなど）";
        st.d[why] = (st.d[why] ?? 0) + 1;
        const judge = (id: number): V => (id < 0 ? "?" : o === undefined || !cands.length ? "?" : cands.some((c) => c.at[facelet] === id) ? "ok" : "bad");
        if (ours >= 0) addV(st.dOurs, judge(ours));
        if (wide >= 0) addV(st.dWide, judge(wide));
        if (narrow >= 0) addV(st.dNarrow, judge(narrow));
      }
    }
  }
  return st;
}

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
const per = (n: number, d: number) => (d ? (n / d).toFixed(2) : "-");
const vstr = (v: VC, frames: number) => `${per(v.ok + v.bad + v.unk, frames)}/フレーム・正 ${pct(v.ok, v.ok + v.bad)}（分からない ${pct(v.unk, v.ok + v.bad + v.unk)}）`;
function report(name: string, s: Stats, vars: string[]): string {
  const L = [`## ${name}（ソルブ中 ${s.frames}: 面 0 ${s.zero}（面ができなかった ${s.unbuilt}）・面あり ${s.face}）`];
  for (const vn of vars) {
    const v = s.vars[vn];
    if (!v) continue;
    L.push(`### ${vn}`);
    L.push(
      `a 姿勢（面ありで面の姿勢と比べたマスの中心のずれ px）: 当てはめ直した後 中央 ${q(v.a, 0.5).toFixed(1)}・90% ${q(v.a, 0.9).toFixed(1)}（前の姿勢のまま 中央 ${q(v.a0, 0.5).toFixed(1)}・90% ${q(v.a0, 0.9).toFixed(1)}）。使ったステッカーの数ごと: ${Object.entries(v.aBy)
        .sort()
        .map(([k, xs]) => `${k} 枚 ${q(xs, 0.5).toFixed(1)}・${q(xs, 0.9).toFixed(1)}（${xs.length} マス）`)
        .join("、")}。姿勢が出なかった ${pct(v.aNo, v.fRan)}`,
    );
    L.push(`b マスの当て方（面の組み立てと同じ）: 前 マス ${pct(v.b[1], v.b[0])}・中の位置まで ${pct(v.b[2], v.b[0])}（${v.b[0]}）→ 後 マス ${pct(v.b[4], v.b[3])}・中の位置まで ${pct(v.b[5], v.b[3])}（${v.b[3]}）`);
    L.push(`c 面 0 のフレームで部品が動いた ${pct(v.zRan, s.zero)}（姿勢が出た ${pct(v.zPose, s.zero)}）。面 0 のフレームあたり:`);
    L.push(`  当てたステッカー 前 ${vstr(v.zPlacedB, s.zero)} → 後 ${vstr(v.zPlacedA, s.zero)}`);
    L.push(`  ID のないマスを読んだ 前 ${vstr(v.zReadB, s.zero)} → 後 ${vstr(v.zReadA, s.zero)}`);
    L.push(`  面ができなかったフレームだけ（${s.unbuilt}）: 当てた 後 ${vstr(v.zUnbuiltPlacedA, s.unbuilt)}・読んだ 後 ${vstr(v.zUnbuiltReadA, s.unbuilt)}`);
    L.push(`  面 0 で外した理由（マーカー/フレーム）: ${Object.entries(v.zWhy).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${per(n, s.zero)}`).join("・")}`);
    L.push(`  当てたステッカー（後）の間違い: ${Object.entries(v.zBad).map(([k, n]) => `${k} ${per(n, s.zero)}`).join("・")}`);
    L.push(`  当てたステッカー（後）の正しさ: ${Object.entries(v.zBy).sort().map(([k, x]) => `${k} ${vstr(x, s.zero)}`).join("、")}`);
    L.push(`  外したステッカーの正しさ（最後の姿勢でいちばん近いマス）: ${Object.entries(v.whyV).map(([k, x]) => `${k} ${vstr(x, s.zero)}`).join("、")}`);
    L.push(`c 面ありのフレームあたり: 組み立てで捨てたマーカーのステッカー 前 ${vstr(v.fDropB, s.face)} → 後 ${vstr(v.fDropA, s.face)}`);
    L.push(`  面に ID のないマスを読んだ 前 ${vstr(v.fReadB, s.face)} → 後 ${vstr(v.fReadA, s.face)}（面にもう ID がある ${per(v.fReadHas, s.face)}・対応が分からない ${per(v.fReadUnk, s.face)}）`);
    L.push(`e 面 0 のうち 3 枚以上の置き場所が決まった ${pct(v.z3, s.zero)}（判定できたものが全部正しい ${pct(v.z3ok, s.zero)}）・面ができなかったフレームだけ ${pct(v.z3Unbuilt, s.unbuilt)}`);
    L.push(`f 時間 ms 中央・99%: 全部 ${q(v.ms, 0.5).toFixed(1)}・${q(v.ms, 0.99).toFixed(1)}、面 0 ${q(v.msZ, 0.5).toFixed(1)}・${q(v.msZ, 0.99).toFixed(1)}、面あり ${q(v.msF, 0.5).toFixed(1)}・${q(v.msF, 0.99).toFixed(1)}`);
  }
  L.push(`基準: 面の組み立ての ID を同じ判定で ${vstr(s.faceV, s.face)}`);
  L.push(
    `d 面の中の ID のないマス ${per(s.dCells, s.face)}/フレーム: ${Object.entries(s.d)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${pct(n, s.dCells)}`)
      .join("・")}。部品の格子で読めた ${vstr(s.dOurs, s.face)}・広く探して読めた ${vstr(s.dWide, s.face)}・同じ格子で読めた ${vstr(s.dNarrow, s.face)}`,
  );
  return L.join("\n");
}

it("マーカーを先に読む: 試作の上限", () => {
  const dir = process.env.MF2_DIR ?? ".";
  const sets = (process.env.MF2_SETS ?? "").split(",").filter(Boolean);
  if (!sets.length) return;
  const solveFrom = new Map((process.env.MF2_SOLVE ?? "").split(",").filter(Boolean).map((x) => x.split("=") as [string, string]).map(([k, v]) => [k, Number(v) * 1000]));
  const tags = (process.env.MF2_TAGS ?? "L,R").split(",");
  const vars = (process.env.MF2_VARS ?? "v0,c250,c500,c1000").split(",");
  const perSet: Record<string, Stats> = {};
  const groups = new Map<string, Stats>();
  for (const set of sets) {
    const [name, recFile, refFile] = set.split(":");
    const rec = JSON.parse(readFileSync(`${dir}/${recFile}`, "utf8")) as { start: number[]; frames: MF2Frame[] };
    const res = JSON.parse(readFileSync(`${dir}/${refFile}`, "utf8")) as RefineResult & { startState?: number[] };
    const video = name.split("_").slice(0, 2).join("_");
    const cond = name.split("_").slice(2).join("_") || "orig";
    for (const tag of tags) {
      const frames = rec.frames.filter((f) => f.tag === tag).sort((a, b) => a.t - b.t);
      if (!frames.length) continue;
      const s = measure(frames, Uint8Array.from(res.startState ?? rec.start), res, solveFrom.get(video) ?? -Infinity, vars);
      perSet[`${name}:${tag}`] = s;
      const g = `${cond}:${tag === "L" ? "ライブ" : "精密解析"}`;
      if (!groups.has(g)) groups.set(g, newStats());
      merge(groups.get(g)!, s);
    }
  }
  for (const [g, s] of groups) console.log(report(g, s, vars));
  if (process.env.MF2_PER) for (const [k, s] of Object.entries(perSet)) console.log(report(k, s, vars));
  if (process.env.MF2_OUT) {
    // 長い配列は分位にまとめる
    const slim = (s: Stats) => ({
      ...s,
      vars: Object.fromEntries(
        Object.entries(s.vars).map(([k, v]) => [
          k,
          { ...v, a: [q(v.a, 0.5), q(v.a, 0.9), v.a.length], a0: [q(v.a0, 0.5), q(v.a0, 0.9)], aBy: Object.fromEntries(Object.entries(v.aBy).map(([n, xs]) => [n, [q(xs, 0.5), q(xs, 0.9), xs.length]])), ms: [q(v.ms, 0.5), q(v.ms, 0.99)], msZ: [q(v.msZ, 0.5), q(v.msZ, 0.99)], msF: [q(v.msF, 0.5), q(v.msF, 0.99)] },
        ]),
      ),
    });
    writeFileSync(process.env.MF2_OUT, JSON.stringify({ groups: Object.fromEntries([...groups].map(([k, s]) => [k, slim(s)])), per: Object.fromEntries(Object.entries(perSet).map(([k, s]) => [k, slim(s)])) }, null, 1));
  }
}, 1_200_000);
