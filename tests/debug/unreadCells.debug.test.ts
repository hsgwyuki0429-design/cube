// 読めないマスを別の読み方で読む（docs/history.md の「読めないマスを別の読み方で読む」）: realVideo の REAL_UNREAD の記録（tests/debug/lib/unreadTap.ts）を
// 正解と照らして、(1) 指の判定（skinFraction）がステッカーの色ごとにどれだけ「指」と見たか・そのうち同じマスで ID が正しく読めていた割合、
// (2) 面の中の ID のないマスを別の読み方（src/aruco/gridReadAlt.ts）で読んだ数・正しさ・化け・時間 を出す。
//   UNREAD_DIR=フォルダ UNREAD_SETS="名前:記録:正解,…"（UNREAD_DIR からの相対。正解は buildTruth の truth/*.ref.json）
//   UNREAD_SOLVE="IMG_5046=12.88,…"（回し始めの判定。これより後の最初の手の回し始め〜最後の手の回し終わりをソルブ中）・UNREAD_OUT=ファイル（JSON）・
//   UNREAD_FIX=L30（理由の「指（判定の間違い）」に使う直した判定: fix10・fix16・L30・L40・L30+fix16）・
//   UNREAD_SKIN="名前:記録,…"（指の判定だけを測り直した記録 REAL_UNREAD_ONLY=base。L30 などの列がない記録に、時刻・スロット・マスで合わせて足す）・UNREAD_CROPLIST=ファイル（色ごとの切り抜きの名前）・UNREAD_PER=1（本ごと）
//   npx vitest run -c vitest.debug.config.ts tests/debug/unreadCells.debug.test.ts --silent=false
// 正しさは M2 と同じ: 面のフレームの面の ID と正解の状態がいちばん合う 24 通りの向き（3 つ以上・8 割以上が合い、ほかの向きより多い）で、
// そのマスに正解の状態（回している手の前後どちらか・100ms のずれまで）でそのステッカーがいるか。決まらなければ「分からない」。
// 理由は M2 の d と同じ順（画像の外 → 回している層 → 指 → 今の読み方（大きさを合わせ直す）で読めた → 速い動き → 小さい → そのほか）。
// M2 の「場所が合っていない（広く探すと読めた）」（0.2〜0.3%）は記録していないので、速い動き・そのほかに入る
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { VIEW, applyMove } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import type { RefineResult } from "../../src/vision/refine";
import { truthAt } from "./lib/funnelTruth";
import { FINGER_COLS, SKIN_FIXES, type UnreadFrame, VARIANTS } from "./lib/unreadTap";

type V = "ok" | "bad" | "?";
type VC = { ok: number; bad: number; unk: number };
const vc = (): VC => ({ ok: 0, bad: 0, unk: 0 });
const addV = (x: VC, v: V) => {
  if (v === "ok") x.ok++;
  else if (v === "bad") x.bad++;
  else x.unk++;
};
const addVC = (a: VC, b: VC) => {
  a.ok += b.ok;
  a.bad += b.bad;
  a.unk += b.unk;
};
const COLORS = ["白", "赤", "緑", "黄", "橙", "青"]; // U R F D L B（色 = センターの面）
// A・B・C: 指の判定の案（src/aruco/colorFill.ts の isFinger。本体で直接 ID の読めたマスは指と見ない。記録に FINGER_COLS の列があるときだけ）
const FIXES = ["fix10", "fix16", ...SKIN_FIXES, "A", "B", "C"] as string[];
// 組み合わせ（d）: 並べた読み方のどれかで読めた ID（読めたものが全部同じときだけ。食い違えば読めないとする）。時間は全部を読んだ合計
const UNIONS = (process.env.UNREAD_UNIONS ?? "g|luma,sh5|g,sh5|luma,sh5|g|luma,sh3|g|luma,base|g|luma|sh5|b,r|g|b|luma|sh2|sh3|sh5|anP|anA").split(",").filter(Boolean);
const COL = { slot: 0, cell: 1, id: 2, out: 3, layer: 4, skin: 5, fix10: 6, fix16: 7, direct: 8, motion: 9, src: 10, dx: 11, dy: 12, aniso: 13, side: 14, module: 15, v0: 16 };

interface ColorStats {
  cells: number; // 場所が合っているマス（画像の中・回している層でない）
  withId: number; // 面に ID がある
  readOk: number; // 直接読めた ID か今の読み方の ID が正しい
  readAny: number; // 直接読めたか今の読み方で読めた
  skin: number; // 指と判定（今）
  skinRead: number; // そのうち同じマスで ID が正しく読めていた
  skinUnread: number; // そのうち ID が読めていない
  fix: Record<string, { skin: number; skinRead: number; dropUnread: number; n: number }>; // 直した判定: 指と判定・そのうち読めていた・今は指で読めていないマスのうち直した判定で指でなくなった
  // 本体で指の判定を使うマス（ID なし追跡の前に ID の入っていないマス: FINGER_COLS の bodyDirect = 0）: マス・今 / 案 B / 案 C で指と判定（A は今と同じ）
  body: { n: number; now: number; B: number; C: number };
}
const newColor = (): ColorStats => ({ cells: 0, withId: 0, readOk: 0, readAny: 0, skin: 0, skinRead: 0, skinUnread: 0, fix: Object.fromEntries(FIXES.map((f) => [f, { skin: 0, skinRead: 0, dropUnread: 0, n: 0 }])), body: { n: 0, now: 0, B: 0, C: 0 } });
interface VarStats {
  read: VC; // 対象（面に ID がない）のマスで読めた
  gain: VC; // そのうち今の読み方（base）では読めなかった
  gainBy: Record<string, VC>; // 理由ごと
  gainSrc: Record<string, VC>; // 向きの出どころごと
  bake: number; // 化け: 面に ID があり今の読み方で読めたマスで、違う ID
  bakeBase: number; // 化けを数えたマス（今の読み方で読めた）
  wrongOnRead: VC; // 面に ID のあるマスで読んだ ID の正しさ
  colorRead: number[]; // 色ごと: 場所が合っているマスで読めた（正しい）
  noDir: number; // 向きがなく読まなかった対象のマス
  gainColor: number[]; // 救えたマス（正しい）の正解の色ごと
  badNear: number; // 救えたマスの間違いのうち、正解の状態を ±300ms に広げると合うもの（正解の手の時刻のずれ）
  badSame: number; // 救えたマスの間違いのうち、読んだ ID が正解のステッカーと同じ色（同じ面の別のステッカー）
}
const newVar = (): VarStats => ({ read: vc(), gain: vc(), gainBy: {}, gainSrc: {}, bake: 0, bakeBase: 0, wrongOnRead: vc(), colorRead: [0, 0, 0, 0, 0, 0], noDir: 0, gainColor: [0, 0, 0, 0, 0, 0], badNear: 0, badSame: 0 });
interface Stats {
  frames: number;
  target: number; // 面の中の ID のないマス
  why: Record<string, number>;
  src: number[]; // 対象のマスの向きの出どころ（なし・動き・勾配）
  colors: ColorStats[];
  vars: Record<string, VarStats>;
  faceV: VC; // 面の ID の正しさ（物差しの基準）
  baseOnTarget: VC;
}
const NAMES = [...VARIANTS.map((v) => v.name), ...UNIONS];
const NEED_DIR = new Set([...VARIANTS.filter((v) => v.needDir).map((v) => v.name), ...UNIONS.filter((u) => u.split("|").every((n) => VARIANTS.find((v) => v.name === n)?.needDir))]);
// 読み方 name の読んだ ID（-1 読めない・-2 向きがない・-3 読まなかった）
function valOf(row: number[], name: string): number {
  const i = VARIANTS.findIndex((v) => v.name === name);
  if (i >= 0) return row[COL.v0 + i];
  const xs = name.split("|").map((n) => valOf(row, n));
  if (xs.every((x) => x <= -2)) return xs.includes(-3) ? -3 : -2;
  const got = xs.filter((x) => x >= 0);
  return got.length && got.every((x) => x === got[0]) ? got[0] : -1;
}
const newStats = (): Stats => ({ frames: 0, target: 0, why: {}, src: [0, 0, 0], colors: COLORS.map(newColor), vars: Object.fromEntries(NAMES.map((n) => [n, newVar()])), faceV: vc(), baseOnTarget: vc() });
function merge(into: Stats, s: Stats): void {
  into.frames += s.frames;
  into.target += s.target;
  for (const [k, n] of Object.entries(s.why)) into.why[k] = (into.why[k] ?? 0) + n;
  s.src.forEach((n, i) => (into.src[i] += n));
  addVC(into.faceV, s.faceV);
  addVC(into.baseOnTarget, s.baseOnTarget);
  s.colors.forEach((c, i) => {
    const t = into.colors[i];
    for (const k of ["cells", "withId", "readOk", "readAny", "skin", "skinRead", "skinUnread"] as const) t[k] += c[k];
    for (const f of FIXES) for (const k of ["skin", "skinRead", "dropUnread", "n"] as const) t.fix[f][k] += c.fix[f][k];
    for (const k of ["n", "now", "B", "C"] as const) t.body[k] += c.body[k];
  });
  for (const [name, v] of Object.entries(s.vars)) {
    const t = into.vars[name];
    addVC(t.read, v.read);
    addVC(t.gain, v.gain);
    addVC(t.wrongOnRead, v.wrongOnRead);
    for (const [k, x] of Object.entries(v.gainBy)) addVC((t.gainBy[k] ??= vc()), x);
    for (const [k, x] of Object.entries(v.gainSrc)) addVC((t.gainSrc[k] ??= vc()), x);
    t.bake += v.bake;
    t.bakeBase += v.bakeBase;
    t.noDir += v.noDir;
    t.badNear += v.badNear;
    t.badSame += v.badSame;
    v.colorRead.forEach((n, i) => (t.colorRead[i] += n));
    v.gainColor.forEach((n, i) => (t.gainColor[i] += n));
  }
}

function movingSets(start: Uint8Array, res: Pick<RefineResult, "moves">): { start: number; end: number; cells: Set<number> }[] {
  let s = start;
  const out: { start: number; end: number; cells: Set<number> }[] = [];
  for (const m of res.moves) {
    const a = stickerIds(s);
    const s2 = applyMove(s, m.move);
    const b = stickerIds(s2);
    const cells = new Set<number>();
    for (let f = 0; f < 54; f++) if (a[f] !== b[f]) cells.add(f);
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

const fixName = process.env.UNREAD_FIX ?? "fix16";
const EXTRA = COL.v0 + VARIANTS.length; // SKIN_FIXES の列の始まり
// 直した判定の値（なければ NaN）: fix10・fix16 は記録の列、SKIN_FIXES は記録の後ろの列か、測り直した記録（extra）から
function fixOf(row: number[], f: string, extra?: number[]): number {
  if (f === "fix10" || f === "fix16") return row[COL[f]];
  if (f === "A" || f === "B" || f === "C") {
    const at = EXTRA + SKIN_FIXES.length;
    const r = row.length >= at + FINGER_COLS.length ? row : extra && extra.length >= at + FINGER_COLS.length ? extra : null;
    if (!r) return Number.NaN;
    if (r[at]) return 0;
    return f === "A" ? row[COL.skin] : r[at + (f === "B" ? 1 : 2)];
  }
  const k = SKIN_FIXES.indexOf(f as (typeof SKIN_FIXES)[number]);
  if (row.length > EXTRA + k) return row[EXTRA + k];
  return extra && extra.length > EXTRA + k ? extra[EXTRA + k] : Number.NaN;
}
const joinCheck = { n: 0, same: 0 };
const cropList: Record<string, string[]> = {};
function measure(name: string, frames: UnreadFrame[], start: Uint8Array, res: RefineResult, solveFrom: number, skinRows?: Map<string, number[]>): Stats {
  const st = newStats();
  const truth = truthAt(start, res);
  const moving = movingSets(start, res);
  const first = res.moves.find((m) => m.start >= solveFrom);
  const s0 = first?.start ?? Number.POSITIVE_INFINITY;
  const s1 = res.moves[res.moves.length - 1]?.end ?? Number.NEGATIVE_INFINITY;
  for (const fr of frames) {
    if (fr.t < s0 || fr.t > s1) continue;
    st.frames++;
    const cands = truth(fr.t);
    // 格子 → キューブの向き（M2 と同じ）
    const reads = fr.faces.flatMap((f) => f.ids.map((id, cell) => [f.slot, cell, id] as const).filter((x) => x[2] >= 0));
    let o: number | undefined;
    if (cands.length && reads.length >= 3) {
      const sc = Array.from({ length: 24 }, (_, oo) => reads.filter(([slot, cell, id]) => cands.some((c) => c.at[VIEW[(oo * 6 + slot) * 9 + cell]] === id)).length);
      const best = Math.max(...sc);
      const oo = sc.indexOf(best);
      if (best >= 3 && best >= 0.8 * reads.length && sc.filter((x) => x === best).length === 1) o = oo;
    }
    for (const row of fr.rows) {
      if (row[COL.out]) continue;
      const slot = row[COL.slot];
      const cell = row[COL.cell];
      const id = row[COL.id];
      const facelet = o === undefined ? -1 : VIEW[(o * 6 + slot) * 9 + cell];
      const judge = (x: number): V => (x < 0 || facelet < 0 || !cands.length ? "?" : cands.some((c) => c.at[facelet] === x) ? "ok" : "bad");
      const turning = facelet >= 0 && moving.some((m) => m.start <= fr.t && m.end >= fr.t && m.cells.has(facelet));
      const layer = !!row[COL.layer] || turning;
      // 正解の色（候補の状態で色が同じときだけ）
      let color = -1;
      if (facelet >= 0 && cands.length) {
        const cs = new Set(cands.map((c) => Math.floor(c.at[facelet] / 9)));
        if (cs.size === 1) color = [...cs][0];
      }
      const base = row[COL.v0];
      const direct = row[COL.direct];
      const readOk = judge(direct) === "ok" || judge(base) === "ok";
      const readAny = direct >= 0 || base >= 0;
      const skin = row[COL.skin] > 0.15;
      const extra = skinRows?.get(`${fr.t}:${slot}:${cell}`);
      if (extra) {
        // 測り直した記録が同じ認識か（今の読み方の ID・今の指の判定が同じ）
        joinCheck.n++;
        if (extra[COL.v0] === base && extra[COL.skin] === row[COL.skin]) joinCheck.same++;
      }
      if (id >= 0) addV(st.faceV, judge(id));
      // (1) 色ごと（場所が合っているマス: 回している層でない）
      if (!layer && color >= 0) {
        const c = st.colors[color];
        c.cells++;
        if (id >= 0) c.withId++;
        if (readOk) c.readOk++;
        if (readAny) c.readAny++;
        if (skin) {
          c.skin++;
          if (readOk) c.skinRead++;
          if (!readAny) c.skinUnread++;
          const key = `${name}_${Math.round(fr.t)}_${slot}_${cell}`;
          const k = `${COLORS[color]}・${readOk ? "読めていた" : readAny ? "読みが違う" : "読めていない"}`;
          (cropList[k] ??= []).push(key);
        }
        for (const f of FIXES) {
          const fv = fixOf(row, f, extra);
          if (Number.isNaN(fv)) continue;
          c.fix[f].n++;
          const fs = fv > 0.15;
          if (fs) {
            c.fix[f].skin++;
            if (readOk) c.fix[f].skinRead++;
          }
          if (skin && !readAny && !fs) c.fix[f].dropUnread++;
        }
        const at = EXTRA + SKIN_FIXES.length;
        const fr2 = row.length >= at + FINGER_COLS.length ? row : extra && extra.length >= at + FINGER_COLS.length ? extra : null;
        if (fr2 && !fr2[at]) {
          c.body.n++;
          if (skin) c.body.now++;
          if (fr2[at + 1]) c.body.B++;
          if (fr2[at + 2]) c.body.C++;
        }
        for (const n of NAMES) if (judge(valOf(row, n)) === "ok") st.vars[n].colorRead[color]++;
      }
      // (2) 面の中の ID のないマス
      if (id < 0) {
        st.target++;
        st.src[row[COL.src]]++;
        const why = layer
          ? "回している層"
          : skin
            ? !(fixOf(row, fixName, extra) <= 0.15)
              ? "指"
              : "指（判定の間違い）"
            : base >= 0
              ? "今の読み方で読めた"
              : row[COL.motion] > 10
                ? "速い動き"
                : row[COL.side] > 0 && row[COL.side] < 10
                  ? "小さい"
                  : "ぶれ・圧縮など";
        st.why[why] = (st.why[why] ?? 0) + 1;
        if (base >= 0) addV(st.baseOnTarget, judge(base));
        NAMES.forEach((n) => {
          const x = valOf(row, n);
          const s = st.vars[n];
          if (x === -2) {
            s.noDir++;
            return;
          }
          if (x < 0) return;
          const j = judge(x);
          addV(s.read, j);
          if (base < 0) {
            addV(s.gain, j);
            addV((s.gainBy[why] ??= vc()), j);
            addV((s.gainSrc[["なし", "動き", "勾配"][row[COL.src]]] ??= vc()), j);
            if (j === "ok" && color >= 0) s.gainColor[color]++;
            if (j === "bad") {
              const wide = [...truth(fr.t - 300), ...truth(fr.t + 300)];
              if (wide.some((c) => c.at[facelet] === x)) s.badNear++;
              if (cands.some((c) => Math.floor(c.at[facelet] / 9) === Math.floor(x / 9))) s.badSame++;
            }
          }
        });
      } else {
        // 化け: 面に ID があり今の読み方で読めたマス
        NAMES.forEach((n) => {
          const x = valOf(row, n);
          const s = st.vars[n];
          if (x >= 0) addV(s.wrongOnRead, judge(x));
          if (base < 0 || x === -2) return;
          s.bakeBase++;
          if (x >= 0 && x !== base) s.bake++;
        });
      }
    }
  }
  return st;
}

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
const per = (n: number, d: number) => (d ? (n / d).toFixed(3) : "-");
const prec = (v: VC) => pct(v.ok, v.ok + v.bad);
function report(name: string, s: Stats, ms: Record<string, [number, number]>): string {
  const L = [`## ${name}（ソルブ中の面ありのフレーム ${s.frames}・面の中の ID のないマス ${per(s.target, s.frames)}/フレーム・基準: 面の ID の正しさ ${prec(s.faceV)}）`];
  L.push(`### 1 指の判定（色ごと。場所が合っているマス = 面の中・画像の中・回している層でない）`);
  L.push(`| 色 | マス | 面に ID・読めた（正しい） | 指と判定（今） | そのうち ID が正しく読めていた | 指で読めていない | ${FIXES.map((f) => `${f}: 指・読めていた`).join(" | ")} | 指で読めていないうち直した判定で指でなくなった（${FIXES.join("・")}） |`);
  L.push(`|---|---|---|---|---|---|${FIXES.map(() => "---|").join("")}---|`);
  s.colors.forEach((c, i) =>
    L.push(
      `| ${COLORS[i]} | ${c.cells} | ${pct(c.withId, c.cells)}・${pct(c.readOk, c.cells)} | ${pct(c.skin, c.cells)}（${c.skin}） | ${pct(c.skinRead, c.skin)} | ${c.skinUnread} | ${FIXES.map((f) => `${pct(c.fix[f].skin, c.fix[f].n)}・${pct(c.fix[f].skinRead, c.fix[f].skin)}`).join(" | ")} | ${FIXES.map((f) => (c.fix[f].n ? pct(c.fix[f].dropUnread, c.skinUnread) : "-")).join("・")} |`,
    ),
  );
  L.push(`本体で指の判定を使うマス（ID なし追跡の前に ID のないマス）で指と判定（今・B・C）: ${s.colors.map((c, i) => `${COLORS[i]} ${c.body.n} マス ${pct(c.body.now, c.body.n)}・${pct(c.body.B, c.body.n)}・${pct(c.body.C, c.body.n)}`).join("、")}`);
  L.push(`### 2 理由（${fixName}）: ${Object.entries(s.why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${pct(n, s.target)}（${per(n, s.frames)}）`).join("・")}`);
  L.push(`向きの出どころ（対象のマス）: なし ${pct(s.src[0], s.target)}・動き ${pct(s.src[1], s.target)}・勾配 ${pct(s.src[2], s.target)}。今の読み方で読めた ${per(s.baseOnTarget.ok + s.baseOnTarget.bad + s.baseOnTarget.unk, s.frames)}/フレーム・正 ${prec(s.baseOnTarget)}`);
  const whys = Object.keys(s.why).sort((a, b) => s.why[b] - s.why[a]);
  L.push(`| 読み方 | 救えた（今の読み方で読めないマス）/フレーム・正しさ | ${whys.join(" | ")} | 化け/フレーム（率） | 面に ID のあるマスで読んだ ID の正しさ | ms/マス | 色ごとの読めた割合（${COLORS.join("・")}） |`);
  L.push(`|---|---|${whys.map(() => "---|").join("")}---|---|---|---|`);
  const msOf = (n: string): number => n.split("|").reduce((a, m) => a + (ms[m] ? ms[m][0] / ms[m][1] : Number.NaN), 0);
  for (const name of NAMES) {
    const v = { name };
    const x = s.vars[v.name];
    L.push(
      `| ${v.name} | ${per(x.gain.ok + x.gain.bad + x.gain.unk, s.frames)}・${prec(x.gain)} | ${whys.map((w) => (x.gainBy[w] ? `${per(x.gainBy[w].ok + x.gainBy[w].bad + x.gainBy[w].unk, s.frames)}・${prec(x.gainBy[w])}` : "0")).join(" | ")} | ${per(x.bake, s.frames)}（${pct(x.bake, x.bakeBase)}） | ${prec(x.wrongOnRead)} | ${msOf(name).toFixed(2)} | ${x.colorRead.map((n, i) => pct(n, s.colors[i].cells)).join("・")} |`,
    );
  }
  L.push(`救えたマスの間違い: ${NAMES.map((n) => `${n} ${s.vars[n].gain.bad}（±300ms で合う ${s.vars[n].badNear}・同じ色 ${s.vars[n].badSame}）`).join("／")}`);
  L.push(`救えたマス（正しい）の正解の色（${COLORS.join("・")}）: ${NAMES.map((n) => `${n} ${s.vars[n].gainColor.map((x) => per(x, s.frames)).join("・")}`).join("／")}`);
  L.push(`向きの出どころごとの救えた数・正しさ: ${NAMES.filter((n) => NEED_DIR.has(n)).map((n) => `${n} ${Object.entries(s.vars[n].gainSrc).map(([k, x]) => `${k} ${per(x.ok + x.bad + x.unk, s.frames)}・${prec(x)}`).join("、")}`).join("／")}`);
  return L.join("\n");
}

it("読めないマスを別の読み方で読む", () => {
  const dir = process.env.UNREAD_DIR ?? ".";
  const sets = (process.env.UNREAD_SETS ?? "").split(",").filter(Boolean);
  if (!sets.length) return;
  const solveFrom = new Map((process.env.UNREAD_SOLVE ?? "").split(",").filter(Boolean).map((x) => x.split("=") as [string, string]).map(([k, v]) => [k, Number(v) * 1000]));
  const skinSets = new Map((process.env.UNREAD_SKIN ?? "").split(",").filter(Boolean).map((x) => x.split(":") as [string, string]));
  const perSet: Record<string, Stats> = {};
  const groups = new Map<string, { s: Stats; ms: Record<string, [number, number]> }>();
  for (const set of sets) {
    const [name, recFile, refFile] = set.split(":");
    const rec = JSON.parse(readFileSync(`${dir}/${recFile}`, "utf8")) as { start: number[]; ms: Record<string, [number, number]>; frames: UnreadFrame[] };
    const res = JSON.parse(readFileSync(`${dir}/${refFile}`, "utf8")) as RefineResult & { startState?: number[] };
    const video = name.split("_").slice(0, 2).join("_");
    const cond = name.split("_").slice(2).join("_") || "orig";
    let skinRows: Map<string, number[]> | undefined;
    if (skinSets.has(name)) {
      const sk = JSON.parse(readFileSync(`${dir}/${skinSets.get(name)}`, "utf8")) as { frames: UnreadFrame[] };
      skinRows = new Map(sk.frames.flatMap((f) => f.rows.map((r) => [`${f.t}:${r[COL.slot]}:${r[COL.cell]}`, r] as const)));
    }
    const s = measure(name, rec.frames, Uint8Array.from(res.startState ?? rec.start), res, solveFrom.get(video) ?? Number.NEGATIVE_INFINITY, skinRows);
    perSet[name] = s;
    if (!groups.has(cond)) groups.set(cond, { s: newStats(), ms: {} });
    const g = groups.get(cond)!;
    merge(g.s, s);
    for (const [k, [a, n]] of Object.entries(rec.ms)) {
      const t = (g.ms[k] ??= [0, 0]);
      t[0] += a;
      t[1] += n;
    }
    if (process.env.UNREAD_PER) console.log(report(name, s, rec.ms));
  }
  for (const [g, { s, ms }] of groups) console.log(report(g, s, ms));
  if (joinCheck.n) console.log(`指の判定を測り直した記録と合わせたマス ${joinCheck.n}・今の読み方の ID と今の指の判定が同じ ${pct(joinCheck.same, joinCheck.n)}`);
  if (process.env.UNREAD_CROPLIST) writeFileSync(process.env.UNREAD_CROPLIST, JSON.stringify(cropList));
  if (process.env.UNREAD_OUT) writeFileSync(process.env.UNREAD_OUT, JSON.stringify({ groups: Object.fromEntries([...groups].map(([k, g]) => [k, g])), per: perSet }, null, 1));
}, 1_200_000);
