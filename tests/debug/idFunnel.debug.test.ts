// 直接読めたステッカーの ID が、認識からライブ・精密解析までの各段でいくつ残ったかを数え、捨てた理由ごとにその読みが正しかったかを出す。
//   1. realVideo の REAL_FUNNEL=ファイル（認識の各段の記録: src/vision/arucoFrame.ts の idFunnel。精密解析の観測も）
//   2. ライブの後段: liveReplay の LIVE_FUNNEL=フォルダ（スロットの確かめ・観測器・ソルブ中の推定が式にした ID）
//   FUNNEL_SETS="名前:認識の記録:正解（精密解析の結果）[:ライブの後段]",…（FUNNEL_DIR からの相対）・FUNNEL_SOLVE="名前=秒,…"（回し始めの判定。
//   これより後の最初の手の回し始め〜最後の手の回し終わりをソルブ中）・FUNNEL_TAG=L|R（ライブ・精密解析）・FUNNEL_OUT=ファイル（表を JSON で）
//   npx vitest run -c vitest.debug.config.ts tests/debug/idFunnel.debug.test.ts --silent=false
// 正しいか（正解の状態: 正解の手順と時刻。回している手の前後どちらかの状態、100ms のずれまで許す）:
//   - 面（ID が 3 つ以上）に入った読み: 正解の状態のどこかの面に、格子の向き 4 通りのどれかで、そのマスにそのステッカーがいるか（面の中の並び）
//   - それ以外（組み立てる前に捨てた・ID の少ない面）: 画像で近く（ステッカー 1.6 枚分）に読めたほかのステッカーの半分以上が、正解の
//     状態でキューブの上でも隣（ステッカーの中心が 1.5 マス以内）にいるか。近くにほかの読みがなければ「分からない」
// どちらも、面のスロット（正面・上…）が正しいかは見ない（面の中身が正しいか）
import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { COLDIR, NORMAL, ROWDIR, applyMove } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { CELL_TURN } from "../../src/track/sight";
import type { FunnelFrame } from "../../src/vision/arucoFrame";
import type { RefineResult } from "../../src/vision/refine";

type Obs = { t: number; faces: { slot: number; ids: number[] }[] };
interface RecDump {
  start: number[];
  frames: FunnelFrame[];
  robs: { t: number; obs: Obs[] }[];
}
interface LiveDump {
  switched: number;
  frames: { t: number; drop: boolean; mode: string; obs?: { slot: number; ids: number[] }[]; used?: [number, number, number][]; unused?: [number, number, number, string][] }[];
}

// facelet の中心（キューブの座標。マスの間隔 1）
const POS: [number, number, number][] = [];
for (let f = 0; f < 54; f++) {
  const face = Math.floor(f / 9);
  const r = Math.floor((f % 9) / 3);
  const c = f % 3;
  POS.push([0, 1, 2].map((k) => NORMAL[face][k] * 1.5 + ROWDIR[face][k] * (r - 1) + COLDIR[face][k] * (c - 1)) as [number, number, number]);
}
const near3 = (a: number, b: number) => Math.hypot(POS[a][0] - POS[b][0], POS[a][1] - POS[b][1], POS[a][2] - POS[b][2]) <= 1.5;

// 正解の状態の候補（時刻 t に回している手の前後。100ms のずれまで）: ステッカー → facelet、facelet → ステッカー
function truthAt(start: Uint8Array, res: RefineResult): (t: number) => { at: Int16Array; where: Int16Array }[] {
  const states: Uint8Array[] = [start];
  for (const m of res.moves) states.push(applyMove(states[states.length - 1], m.move));
  const tabs = states.map((s) => {
    const at = stickerIds(s);
    const where = new Int16Array(54);
    for (let f = 0; f < 54; f++) where[at[f]] = f;
    return { at, where };
  });
  return (t: number) => {
    const out: (typeof tabs)[number][] = [];
    for (let j = 0; j <= res.moves.length; j++) {
      const began = j === 0 || res.moves[j - 1].start <= t + 100;
      const still = j === res.moves.length || res.moves[j].end >= t - 100;
      if (!began) break;
      if (still) out.push(tabs[j]);
    }
    return out;
  };
}

type Verdict = "ok" | "bad" | "?";
// 面の中の並び: 正解のどこかの面・向きで、そのマスにそのステッカーがいる数がいちばん多いもの → マスごと
function faceVerdict(ids: number[], cands: { at: Int16Array }[]): Verdict[] {
  let best: boolean[] | null = null;
  let bn = -1;
  // 回している途中の面は、回している層と残りで前後の状態が混ざるので、マスごとに候補のどれかと合えばよい
  for (let F = 0; F < 6; F++)
    for (let r = 0; r < 4; r++) {
      const ok = ids.map((id, c) => id >= 0 && cands.some((s) => s.at[F * 9 + CELL_TURN[r * 9 + c]] === id));
      const n = ok.filter(Boolean).length;
      if (n > bn) {
        bn = n;
        best = ok;
      }
    }
  return ids.map((id, c) => (id < 0 ? "?" : best![c] ? "ok" : "bad"));
}
// 近くの読みとの隣り合い
function nearVerdict(id: number, x: number, y: number, pitch: number, others: { id: number; x: number; y: number }[], cands: { where: Int16Array }[]): Verdict {
  const nb = others.filter((o) => o.id !== id && Math.hypot(o.x - x, o.y - y) < 1.6 * pitch);
  if (!nb.length) return "?";
  const good = nb.filter((o) => cands.some((s) => near3(s.where[id], s.where[o.id]))).length;
  return good * 2 >= nb.length ? "ok" : "bad";
}

// 段ごとの数: 残った・捨てた（理由ごと）、それぞれ正しい・間違い・分からない
type Tally = { n: number; ok: number; bad: number; unk: number };
const tally = (): Tally => ({ n: 0, ok: 0, bad: 0, unk: 0 });
function add(t: Tally, v: Verdict): void {
  t.n++;
  if (v === "ok") t.ok++;
  else if (v === "bad") t.bad++;
  else t.unk++;
}

it("直接読めた ID が各段でどれだけ残ったか", () => {
  const dir = process.env.FUNNEL_DIR ?? ".";
  const tagWant = process.env.FUNNEL_TAG ?? "R";
  const solveFrom = new Map((process.env.FUNNEL_SOLVE ?? "").split(",").filter(Boolean).map((x) => x.split("=") as [string, string]).map(([k, v]) => [k, Number(v) * 1000]));
  const sets = (process.env.FUNNEL_SETS ?? "").split(",").filter(Boolean);
  // 段 → 場面（solve / other）→ 数
  const table = new Map<string, Record<string, Tally>>();
  const bump = (stage: string, phase: string, v: Verdict) => {
    let row = table.get(stage);
    if (!row) table.set(stage, (row = { solve: tally(), other: tally() }));
    add(row[phase], v);
  };
  const frameCount = { solve: 0, other: 0 };
  const badAt: number[] = [];
  for (const set of sets) {
    const [name, recFile, refFile, liveFile] = set.split(":");
    const rec = JSON.parse(readFileSync(`${dir}/${recFile}`, "utf8")) as RecDump;
    const res = JSON.parse(readFileSync(`${dir}/${refFile}`, "utf8")) as RefineResult;
    const live = liveFile ? (JSON.parse(readFileSync(`${dir}/${liveFile}`, "utf8")) as LiveDump) : null;
    const liveAt = new Map((live?.frames ?? []).map((f) => [f.t, f]));
    // 正解（buildTruth の truth/*.ref.json）は始まりの状態を持つ。なければ読みの始まりの状態
    const truth = truthAt(Uint8Array.from((res as RefineResult & { startState?: number[] }).startState ?? rec.start), res);
    const sf = solveFrom.get(name) ?? -Infinity;
    const first = res.moves.find((m) => m.start >= sf);
    const s0 = first?.start ?? Infinity;
    const s1 = res.moves[res.moves.length - 1]?.end ?? -Infinity;
    // 精密解析の観測: フレームの時刻 → そのフレームで出た観測。観測器の今の中身はフレームの順に追う
    const robsAt = new Map(rec.robs.map((r) => [r.t, r.obs]));
    let lastObs: Obs | null = null;
    let lastLiveObs: { slot: number; ids: number[] }[] | null = null;
    const frames = rec.frames.filter((f) => f.tag === tagWant);
    for (let i = 0; i < frames.length; i++) {
      const fr = frames[i];
      const phase = fr.t >= s0 && fr.t <= s1 ? "solve" : "other";
      frameCount[phase]++;
      const cands = truth(fr.t);
      if (!cands.length) continue;
      const pitch = (median(fr.det.map((d) => d[3])) || 20) * 2.5;
      // 近くの読み: 組み立てる前に読めたもの全部
      const others = fr.det.map(([id, x, y]) => ({ id, x, y }));
      const detV = new Map<number, Verdict>();
      for (const [id, x, y] of fr.det) detV.set(id, nearVerdict(id, x, y, pitch, others, cands));
      // 出した面の読みの正しさ（ID 3 つ以上の面は並び、ほかは近く）
      const outV = new Map<string, Verdict>();
      for (const f of fr.faces) {
        const n = f.ids.filter((x) => x >= 0).length;
        const fv = n >= 3 ? faceVerdict(f.ids, cands) : null;
        f.ids.forEach((id, c) => {
          if (id < 0) return;
          outV.set(`${f.slot}:${c}:${id}`, fv ? fv[c] : nearVerdict(id, f.at[c * 2], f.at[c * 2 + 1], pitch, others, cands));
        });
      }
      for (const [id] of fr.det) bump("1 読めた（組み立ての前）", phase, detV.get(id)!);
      const dropped = new Set<number>();
      for (const [id, why] of fr.drop) {
        if (!detV.has(id)) continue;
        dropped.add(id);
        bump(`2 組み立てで捨てた: ${why}`, phase, detV.get(id)!);
      }
      const faceIds = new Set(fr.faces.flatMap((f) => f.ids.filter((x) => x >= 0)));
      if (fr.frame) {
        // このフレームの面を全部捨てた（面の割り当ての入れ替わり・正面なし）
        for (const [id] of fr.det) if (!dropped.has(id)) bump(`3 フレームごと捨てた: ${fr.frame}`, phase, detV.get(id)!);
        // ライブのソルブ中: スロットなしの見え方（FrameResult.unslotted）として推定の式に入ったか
        const lf = live ? liveAt.get(fr.t) : undefined;
        if (lf?.mode === "P") for (const [id] of fr.det) if (!dropped.has(id)) bump(lf.used?.some((u) => u[2] === id) ? "8 フレームごと捨てたが推定の式に入った" : "8 フレームごと捨てて推定でも使わなかった", phase, detV.get(id)!);
        continue;
      }
      for (const id of fr.dedupe) if (detV.has(id)) bump("4 同じステッカーを 1 か所に（dedupe）", phase, detV.get(id)!);
      for (const [id] of fr.det) if (!dropped.has(id) && !faceIds.has(id) && !fr.dedupe.includes(id)) bump("2 組み立てで捨てた: 理由なし", phase, detV.get(id)!);
      // 面に入った読み: 直接読んだ（rot ≥ 0）・向きの食い違い（rot = -1 で組み立ての前に読めていた）・後から足した（格子で読んだ・引き継いだ）
      const direct: { slot: number; c: number; id: number; v: Verdict }[] = [];
      for (const f of fr.faces)
        f.ids.forEach((id, c) => {
          if (id < 0) return;
          const v = outV.get(`${f.slot}:${c}:${id}`)!;
          const d = (f.rot?.[c] ?? -1) >= 0;
          if (d) {
            direct.push({ slot: f.slot, c, id, v });
            bump(detV.has(id) ? "5 面に入った（直接）" : "5 面に入った（直接・格子で足した）", phase, v);
            if (process.env.FUNNEL_BAD && v === "bad") badAt.push(fr.t);
          } else bump(detV.has(id) ? "5 面に入ったが直接でない（向きが食い違う）" : "5 面に入ったが直接でない（引き継いだ ID）", phase, v);
        });
      // 後段
      if (tagWant === "R") {
        // 精密解析の観測器: このフレームの後の観測器の中身（このフレームか次の 2 枚で出た観測を含める: 1 枚だけ見えた状態は次で決まる）
        const now = robsAt.get(fr.t);
        if (now?.length) lastObs = now[now.length - 1];
        const soon = [lastObs, ...[1, 2].flatMap((k) => robsAt.get(frames[i + k]?.t ?? Number.NaN) ?? [])].filter((o): o is Obs => !!o);
        for (const d of direct) {
          const inObs = soon.some((o) => o.faces.some((f) => f.slot === d.slot && f.ids[d.c] === d.id));
          bump(inObs ? "6 観測に入った" : `6 観測器で落ちた（${!fr.faces.some((f) => f.slot === 2 && f.ids.filter((x) => x >= 0).length >= 2) ? "正面が少ない" : "続かない・横の面が少ない"}）`, phase, d.v);
        }
      } else if (live) {
        const lf = liveAt.get(fr.t);
        if (!lf) {
          for (const d of direct) bump("6 ライブの記録にない", phase, d.v);
          continue;
        }
        if (lf.obs) lastLiveObs = lf.obs;
        for (const d of direct) {
          if (lf.mode === "P") {
            const used = lf.used?.some(([s, c, id]) => s === d.slot && c === d.c && id === d.id);
            const why = lf.unused?.find(([s, c, id]) => s === d.slot && c === d.c && id === d.id)?.[3] ?? "?";
            bump(used ? "7 推定の式に入った（ソルブ中）" : `7 推定で使わなかった: ${why}`, phase, d.v);
            continue;
          }
          if (lf.drop) {
            bump("6 スロットの確かめで捨てた（slotCheck）", phase, d.v);
            continue;
          }
          const inObs = !!lastLiveObs?.some((f) => f.slot === d.slot && f.ids[d.c] === d.id);
          bump(inObs ? "7 観測に入った" : "7 観測器で落ちた", phase, d.v);
        }
      }
    }
  }
  if (process.env.FUNNEL_BAD) {
    // 面に入った直接の読みが正解と食い違ったフレームの時刻（0.5 秒ごと）
    const h = new Map<number, number>();
    for (const t of badAt) h.set(Math.floor(t / 500) / 2, (h.get(Math.floor(t / 500) / 2) ?? 0) + 1);
    console.log([...h].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}s:${v}`).join(" "));
  }
  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
  const lines = [`フレーム ソルブ中 ${frameCount.solve}・それ以外 ${frameCount.other}（${tagWant}）`, "段 | ソルブ中: 数（1 フレームあたり）・正しい / 間違い / 分からない | それ以外: 同じ"];
  for (const [stage, row] of [...table].sort((a, b) => a[0].localeCompare(b[0]))) {
    const cell = (p: "solve" | "other") => {
      const x = row[p];
      return `${x.n}（${(x.n / Math.max(1, frameCount[p])).toFixed(2)}）・${pct(x.ok, x.ok + x.bad)} / ${pct(x.bad, x.ok + x.bad)} / ${pct(x.unk, x.n)}`;
    };
    lines.push(`${stage} | ${cell("solve")} | ${cell("other")}`);
  }
  console.log(lines.join("\n"));
  if (process.env.FUNNEL_OUT) writeFileSync(process.env.FUNNEL_OUT, JSON.stringify({ frames: frameCount, table: Object.fromEntries(table) }, null, 1));
}, 600_000);

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}
