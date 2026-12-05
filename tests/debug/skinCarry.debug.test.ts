// 指の判定の見間違いを直した案で、ID なし追跡（src/aruco/idTrack.ts）が引き継いだ ID がどう変わるか（docs/history.md の「指の判定の
// 見間違いを直すと」）: realVideo の REAL_CARRY の記録（tests/debug/lib/skinCarry.ts）を正解の状態と照らして、ソルブ中の 1 フレームあたりの
// 引き継いだ ID の数・正しさ（道ごと: 色が分からず指と見て引き継いだ allow・色が合って引き継いだ）・正解の色ごと、ライブの masked の割合を出す。
//   SC_DIR=フォルダ SC_SETS="名前:記録:正解,…"（SC_DIR からの相対。名前は「案/まとめる名前/本の名前」: base/R-5000k/IMG_5046 など。「:」は使わない。
//   正解は精密解析の結果の形（moves の start・end）: buildTruth の truth/*.ref.json か liveReplay の ref-*.json）・SC_OUT=ファイル（JSON）
//   npx vitest run -c vitest.debug.config.ts tests/debug/skinCarry.debug.test.ts --silent=false
// 記録の tag（L = ライブ・R = 精密解析）は、まとめる名前が R で始まれば R、ほかは L（SC_TAG で決める）。
// 正しさ: 引き継ぐ前の ID（直接・格子・色で補った）が 3 つ以上ある面で、正解の状態（回している手の前後どちらか・100ms のずれまで: truthAt）の
// どの面・向き（4 通り）がいちばん合うかを決め（3 つ以上・8 割以上が合い、ほかより多い）、引き継いだマスにそのステッカーがいるか。
// 決まらなければ「分からない」。ソルブ中 = 正解の最初の手の回し始め〜最後の手の回し終わり
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { CELL_TURN } from "../../src/track/sight";
import type { RefineResult } from "../../src/vision/refine";
import { type TruthTab, truthAt } from "./lib/funnelTruth";
import type { CarryFrame } from "./lib/skinCarry";

type VC = { ok: number; bad: number; unk: number };
const vc = (): VC => ({ ok: 0, bad: 0, unk: 0 });
const COLORS = ["白", "赤", "緑", "黄", "橙", "青"];
interface Stats {
  frames: number; // ソルブ中で面のあるフレーム
  allow: VC; // 色が分からず指と見て引き継いだ
  color: VC; // 色が合って引き継いだ
  allowColor: VC[]; // allow の正解の色ごと（分からないものは数えない）
  masked: { cells: number; masked: number; unread: number; maskedUnread: number };
}
const newStats = (): Stats => ({ frames: 0, allow: vc(), color: vc(), allowColor: COLORS.map(vc), masked: { cells: 0, masked: 0, unread: 0, maskedUnread: 0 } });
const add = (a: VC, b: VC) => {
  a.ok += b.ok;
  a.bad += b.bad;
  a.unk += b.unk;
};
function merge(a: Stats, b: Stats): void {
  a.frames += b.frames;
  add(a.allow, b.allow);
  add(a.color, b.color);
  b.allowColor.forEach((x, i) => add(a.allowColor[i], x));
  for (const k of ["cells", "masked", "unread", "maskedUnread"] as const) a.masked[k] += b.masked[k];
}

// 面の置き方（正解の面 F・向き r）。決まらなければ null
function placeFace(ids: number[], cands: TruthTab[]): { F: number; r: number } | null {
  const known = ids.filter((x) => x >= 0).length;
  if (known < 3) return null;
  let best: { F: number; r: number } | null = null;
  let bn = -1;
  let second = -1;
  for (let F = 0; F < 6; F++)
    for (let r = 0; r < 4; r++) {
      let n = 0;
      for (let c = 0; c < 9; c++) if (ids[c] >= 0 && cands.some((s) => s.at[F * 9 + CELL_TURN[r * 9 + c]] === ids[c])) n++;
      if (n > bn) {
        second = bn;
        bn = n;
        best = { F, r };
      } else if (n > second) second = n;
    }
  return bn >= 3 && bn >= 0.8 * known && bn > second ? best : null;
}

function one(carryFile: string, truthFile: string, tag: string): Stats {
  const d = JSON.parse(readFileSync(carryFile, "utf8")) as { start: number[]; masked: Stats["masked"]; frames: CarryFrame[] };
  const truth = JSON.parse(readFileSync(truthFile, "utf8")) as Pick<RefineResult, "moves">;
  const start = Uint8Array.from(d.start);
  const at = truthAt(start, truth);
  const t0 = truth.moves[0].start;
  const t1 = truth.moves[truth.moves.length - 1].end;
  const s = newStats();
  if (tag === "L") s.masked = { ...d.masked };
  for (const fr of d.frames) {
    if (fr.tag !== tag || fr.t < t0 || fr.t > t1 || !fr.faces.length) continue;
    s.frames++;
    const cands = at(fr.t);
    for (const f of fr.faces) {
      if (!f.carried.length) continue;
      const place = placeFace(f.ids, cands);
      for (const [cell, id, route] of f.carried) {
        const into = route ? s.color : s.allow;
        if (!place) {
          into.unk++;
          continue;
        }
        const k = place.F * 9 + CELL_TURN[place.r * 9 + cell];
        const ok = cands.some((x) => x.at[k] === id);
        if (ok) into.ok++;
        else into.bad++;
        if (!route) {
          const col = Math.floor(cands[0].at[k] / 9);
          if (ok) s.allowColor[col].ok++;
          else s.allowColor[col].bad++;
        }
      }
    }
  }
  return s;
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const per = (a: number, f: number) => (f ? (a / f).toFixed(3) : "-");
const n = (v: VC) => v.ok + v.bad + v.unk;

it("skinCarry", () => {
  const dir = process.env.SC_DIR ?? ".";
  const sets = (process.env.SC_SETS ?? "").split(",").filter(Boolean);
  const groups = new Map<string, Stats>();
  const books: Record<string, Stats> = {};
  for (const set of sets) {
    const [name, carry, truth] = set.split(":");
    const [variant, group] = name.split("/");
    const st = one(`${dir}/${carry}`, `${dir}/${truth}`, process.env.SC_TAG ?? (group.startsWith("R") ? "R" : "L"));
    books[name] = st;
    const key = `${variant}/${group}`;
    if (!groups.has(key)) groups.set(key, newStats());
    merge(groups.get(key)!, st);
  }
  const L: string[] = ["| 案/まとめ | フレーム | allow: 引き継いだ/フレーム | allow: 正しい | allow: 間違い/フレーム | allow: 分からない | 色が合う: 引き継いだ/フレーム・正しい | masked（面のマス） | masked（ID のないマス） | allow の正しさ（正解の色ごと " + COLORS.join("・") + "） |", "|---|---|---|---|---|---|---|---|---|---|"];
  for (const [key, s] of [...groups].sort()) {
    L.push(
      `| ${key} | ${s.frames} | ${per(n(s.allow), s.frames)} | ${pct(s.allow.ok, s.allow.ok + s.allow.bad)} | ${per(s.allow.bad, s.frames)} | ${pct(s.allow.unk, n(s.allow))} | ${per(n(s.color), s.frames)}・${pct(s.color.ok, s.color.ok + s.color.bad)} | ${pct(s.masked.masked, s.masked.cells)} | ${pct(s.masked.maskedUnread, s.masked.unread)} | ${s.allowColor.map((c) => `${per(c.ok + c.bad, s.frames)}・${pct(c.ok, c.ok + c.bad)}`).join(" / ")} |`,
    );
  }
  console.log(L.join("\n"));
  if (process.env.SC_OUT) writeFileSync(process.env.SC_OUT, JSON.stringify({ groups: Object.fromEntries(groups), books }));
});
