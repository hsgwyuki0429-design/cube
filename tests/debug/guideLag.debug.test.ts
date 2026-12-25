// スクランブルの案内（上に出る手順）が、手を回し終えてからどれだけ遅れて進むかを、スマートキューブつきの書き出しで測る。
// 書き出しに残るスクランブル中のライブの読みを追跡に通し直し、案内の道筋の k 手目まで進んだ時刻を、キューブが同じ状態になったと知らせた時刻と比べる
//   GL_FILES=書き出し,…（なければ何もしない） GL_OPT='{"…":…}'（追跡の設定に重ねる） GL_SHOW=1（1 手ずつ）
//   GL_LOSE=v9: 速く動くマスほど読めなくする（小さいシールの見込み。lib/lose.ts。v9 = 1/4 のシールくらい）
//   npx vitest run -c vitest.debug.config.ts tests/debug/guideLag.debug.test.ts --silent=false
// 出すもの: 手ごとの遅れ（中央・平均・90% 点）と、その内訳 = 回し終わってから最初に使えた読みまで・使えた読みが出てから案内が進むまで
import { it } from "vitest";
import { ScrambleGuide } from "../../src/app/scrambleGuide";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { type CubeState, MOVE_NAMES, VIEW, applyMoves, statesEqual } from "../../src/cube/model";
import { stickerIdAt } from "../../src/cube/stickers";
import { type SmartCubeLog, decodeLog, fitClock, moveTimes } from "../../src/smartcube/record";
import { type EngineOptions, TrackerEngine } from "../../src/track/engine";
import { type LoggedReading, mergeOptions } from "../../src/track/liveLog";
import { kept, lose } from "./lib/lose";
import { loadLiveLog, loadSmartCubeLog } from "./lib/recording";

const q = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
const AHEAD_MS = 150; // キューブの知らせとのずれをこれだけ許す
const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : "-");

// ライブの読みのマスを、lose と同じ決まりで消す（場所は面の外枠の 9 等分から）
function loseCells(readings: LoggedReading[], mode: string, seed: number): LoggedReading[] {
  const lerp = (a: number[], b: number[], k: number) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  const frames = readings.map((r) => ({
    t: r.t,
    markers: (r.sight?.faces ?? []).flatMap((f) => {
      const q = [0, 1, 2, 3].map((i) => [f.quad[i * 2], f.quad[i * 2 + 1]]);
      const at = (u: number, v: number) => lerp(lerp(q[0], q[1], u / 3), lerp(q[3], q[2], u / 3), v / 3);
      return f.ids.flatMap((id, c) => {
        if (id < 0) return [];
        const [x, y] = [c % 3, Math.floor(c / 3)];
        const corners = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)].flat();
        return [{ id, corners, side: 0.72 * Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) }];
      });
    }),
  }));
  const left = lose(frames, mode, seed);
  return readings.map((r, i) => {
    const seen = new Set((left[i].markers as { id: number }[]).map((m) => m.id));
    const cut = (ids: number[] | undefined) => ids?.map((id) => (seen.has(id) ? id : -1));
    const faces = r.faces.map((f) => ({ ...f, ids: cut(f.ids), valid: f.valid.map((v, c) => v && (!f.ids || seen.has(f.ids[c]))) })).filter((f) => f.valid.some(Boolean));
    const sight = r.sight && { ...r.sight, faces: r.sight.faces.map((f) => ({ ...f, ids: cut(f.ids)!, rot: f.rot.map((x, c) => (seen.has(f.ids[c]) ? x : -1)) })).filter((f) => f.ids.some((id) => id >= 0)) };
    return { ...r, faces, sight } as LoggedReading;
  });
}

it("案内が進むまでの遅れ", () => {
  const files = (process.env.GL_FILES ?? "").split(",").filter(Boolean);
  const over = JSON.parse(process.env.GL_OPT ?? "{}") as Partial<EngineOptions>;
  const all: { lag: number; first: number; axis: string }[] = [];
  let missed = 0;
  let early = 0;
  let turns = 0;
  let ahead = 0; // 案内が本当より先へ進んだ回数（後で戻ったもの）
  let wrongMs = 0;
  let falseWarn = 0;
  let falseMs = 0;
  let replans = 0;
  let unseen = 0; // 0.4 秒より長く違う所にいたのに、出さなかった
  const slips: number[] = [];
  let lookMs = 0;
  for (const file of files) {
    const name = file.replace(/^.*\//, "").slice(11, 26);
    const seg = loadLiveLog(file).log.segments[0] as { options: unknown; events: { t: number; kind: string; data?: any }[]; readings: (LoggedReading & { out?: any })[] };
    if (process.env.GL_LOSE) {
      seg.readings = loseCells(seg.readings, process.env.GL_LOSE, Number(process.env.GL_LOSE_SEED ?? 7));
      console.log(`残した割合 ${(100 * kept.all).toFixed(0)}%・速い所 ${(100 * kept.fast).toFixed(0)}%`);
    }
    const dec = decodeLog(loadSmartCubeLog(file) as SmartCubeLog);
    const ts = moveTimes(dec.moves, fitClock(dec.moves));
    // 案内が出ていた区間
    let opts: unknown = seg.options;
    let shown = false;
    for (let i = 0; i < seg.events.length; i++) {
      const e = seg.events[i];
      if (e.kind !== "options") continue;
      opts = mergeOptions(opts, e.data);
      const path = (e.data as { path?: { start: number[]; moves: number[] } | null }).path;
      // 実機が途中で作り直した案内は見ない（最初の案内のまま、スクランブルが終わるまで）
      if (path === null) shown = false;
      if (!path?.moves.length || path.moves.length < 10 || shown) continue;
      shown = true;
      const until = seg.events.find((x, j) => j > i && x.kind === "options" && x.data?.path === null)?.t ?? Infinity;
      const guide = new ScrambleGuide(Uint8Array.from(path.start), path.moves);
      // 正解: キューブの手をたどって、案内の k 手目の状態になった時刻
      let cs: CubeState = Uint8Array.from(path.start);
      const at = new Array<number>(path.moves.length + 1).fill(NaN);
      const quarters: { t: number; state: CubeState }[] = [];
      dec.moves.forEach((m, k) => {
        const t = ts[k] ?? m.hostMs;
        if (t === undefined || t < e.t - 200 || t > until + 200) return;
        cs = applyMoves(cs, m.moves);
        quarters.push({ t, state: cs });
        const g = guide.states.findIndex((s) => statesEqual(s, cs));
        if (g >= 0) at[g] = t;
      });
      const engine = new TrackerEngine(Uint8Array.from(path.start), ARUCO_REFS, mergeOptions(opts, { ...over, path }) as Partial<EngineOptions>);
      const reached = new Array<number>(path.moves.length + 1).fill(NaN);
      const reads = seg.readings.filter((r) => r.t > e.t && r.t < Math.min(until, (at[path.moves.length] || Infinity) + 3000));
      let done = 0;
      let aheadFrom = -1;
      let what = "";
      let warned = false;
      let gone = false;
      let slipT = -1;
      let prevT = e.t;
      const spans: string[] = [];
      let lastT = e.t;
      const synced = at.filter(Number.isFinite).length > path.moves.length / 2;
      const truthAt = (t: number) => {
        let s: CubeState = Uint8Array.from(path.start);
        for (const x of quarters) if (x.t <= t) s = x.state;
        return s;
      };
      for (const r of reads) {
        const u = engine.push(r.dropped ? { ...r, faces: [] } : r, r.sight);
        // 3D の状態が、本当の状態（前後 AHEAD_MS のどれか）と違う間
        if (synced) {
          const s0 = Uint8Array.from(engine.snapshot().state);
          const near = quarters.some((x) => Math.abs(x.t - r.t) < AHEAD_MS && statesEqual(x.state, s0)) || statesEqual(truthAt(r.t - AHEAD_MS), s0) || statesEqual(truthAt(r.t), s0);
          if (near) {
            if (aheadFrom >= 0 && process.env.GL_SPANS && r.t - aheadFrom > 100) spans.push(`${name} ${((aheadFrom - e.t) / 1000).toFixed(2)}秒 ${f0(r.t - aheadFrom)}ms ${what}`);
            aheadFrom = -1;
          }
          else {
            if (aheadFrom < 0) {
              aheadFrom = r.t;
              const p0 = guide.locate(s0, done);
              const p1 = guide.locate(truthAt(r.t), done);
              const say = (p: typeof p0) => (p.fix === null ? "外" : p.fix.length ? `${p.done}+戻${p.fix.map((m) => MOVE_NAMES[m]).join("")}` : `${p.done}${p.half ? "半" : ""}`);
              what = `出した ${say(p0)}・本当 ${say(p1)}・次 ${path.moves.slice(p1.done, p1.done + 2).map((m) => MOVE_NAMES[m]).join(" ")}`;
              if (!p0.fix?.length && p0.fix && (p0.done > p1.done || (p1.fix?.length ?? 1) > 0)) ahead++;
            }
            wrongMs += Math.min(50, r.t - lastT);
          }
          lookMs += Math.min(50, r.t - lastT);
        }
        lastT = r.t;
        if (synced && done < path.moves.length) {
          const real = guide.locate(truthAt(r.t), done);
          const now = guide.locate(Uint8Array.from(engine.snapshot().state), done);
          const off = now.fix === null || now.fix.length > 0;
          const realOff = real.fix === null || real.fix.length > 0;
          // 本当は案内どおりなのに「ずれています」を出した
          if (off && !realOff) {
            if (!warned) falseWarn++;
            warned = true;
            falseMs += Math.min(50, r.t - prevT);
          } else warned = false;
          // 道筋に戻る手がない = アプリは案内を作り直す
          if (now.fix === null && !gone) replans++;
          gone = now.fix === null;
          // 本当に違う手を回した: 「ずれています」が出るまで
          if (realOff) {
            if (slipT < 0) slipT = quarters.filter((x) => x.t <= r.t).at(-1)?.t ?? r.t;
            if (off && slipT !== Infinity) {
              slips.push(r.t - slipT);
              slipT = Infinity;
            }
          } else {
            if (slipT >= 0 && slipT !== Infinity && r.t - slipT > 400) unseen++;
            slipT = -1;
          }
          prevT = r.t;
        }
        if (!u) continue;
        const pos = guide.locate(Uint8Array.from(u.state), done);
        if (pos.fix && !pos.fix.length) {
          if (pos.done > done) for (let k = done + 1; k <= pos.done; k++) if (Number.isNaN(reached[k])) reached[k] = r.t;
          done = pos.done;
        }
      }
      if (spans.length) console.log(spans.join("\n"));
      const rows: string[] = [];
      for (let k = 1; k <= path.moves.length; k++) {
        if (Number.isNaN(at[k])) continue;
        turns++;
        const lag = reached[k] - at[k];
        if (!Number.isFinite(lag)) {
          missed++;
          rows.push(`${MOVE_NAMES[path.moves[k - 1]]}:×`);
          continue;
        }
        if (lag < -250) early++;
        // 回し終わってから、前の状態と違うマスが ID で読めた最初の読み（向き・場所は問わない: 24 通りのどれかで k の状態に合い、k-1 には合わない）
        const a = guide.states[k - 1];
        const b = guide.states[k];
        const fits = (r: LoggedReading, s: CubeState) => {
          const sees = r.faces.flatMap((f) => f.ids?.map((id, c) => ({ slot: f.slot, c, id })) ?? []).filter((x) => x.id >= 0);
          if (sees.length < 4) return -1;
          let best = 99;
          for (let o = 0; o < 24; o++) {
            let bad = 0;
            for (const x of sees) if (stickerIdAt(s, VIEW[(o * 6 + x.slot) * 9 + x.c]) !== x.id) bad++;
            best = Math.min(best, bad);
          }
          return best;
        };
        const seen = reads.find((r) => r.t > at[k] - 250 && !r.dropped && r.faces.length && fits(r, b) === 0 && fits(r, a) > 0);
        const first = seen ? seen.t - at[k] : NaN;
        all.push({ lag, first, axis: "URFDLB"[Math.floor(path.moves[k - 1] / 3)] });
        rows.push(`${MOVE_NAMES[path.moves[k - 1]]}:${f0(lag)}(${f0(first)})`);
        if (process.env.GL_WHY && lag > Number(process.env.GL_WHY))
          rows.push(`\n     ${reads.filter((r) => r.t > at[k] - 250 && r.t < reached[k] + 20).map((r) => `${f0(r.t - at[k])}:${r.faces.map((f) => `${"URFDLB"[f.slot]}${f.ids?.filter((x) => x >= 0).length}`).join("")}${r.dropped ? "捨" : ""}(前${fits(r, a)}後${fits(r, b)})`).join(" ")}\n    `);
      }
      const L = all.slice(-rows.length).map((x) => x.lag);
      console.log(`${name} 案内 ${path.moves.length} 手・${((until - e.t) / 1000).toFixed(1)} 秒・読み ${reads.length}・キューブの手 ${quarters.length}・遅れ 中央 ${f0(q(L, 0.5))}${process.env.GL_SHOW ? `\n   ${rows.join(" ")}` : ""}`);
    }
  }
  console.log(`状態が本当と違っていた時間 ${((100 * wrongMs) / lookMs).toFixed(1)}%（${(lookMs / 1000).toFixed(0)} 秒のうち）・本当より先へ進みすぎた ${ahead} 回`);
  console.log(`「ずれています」を間違えて出した ${falseWarn} 回・${(falseMs / 1000).toFixed(1)} 秒・道筋を見失った ${replans} 回／本当に違う手 ${slips.length + unseen} 回のうち出した ${slips.length}・出すまで 中央 ${f0(q(slips, 0.5))}・90% ${f0(q(slips, 0.9))}`);
  const L = all.map((x) => x.lag);
  const F = all.map((x) => x.first).filter(Number.isFinite);
  console.log(`全部: 手 ${turns}・着かなかった ${missed}・250ms より早い ${early}・遅れ 中央 ${f0(q(L, 0.5))}・平均 ${f0(L.reduce((a, b) => a + b, 0) / L.length)}・90% ${f0(q(L, 0.9))}・0.5 秒より遅い ${L.filter((x) => x > 500).length}・1 秒より遅い ${L.filter((x) => x > 1000).length}`);
  console.log(`  見えるまで 中央 ${f0(q(F, 0.5))}・90% ${f0(q(F, 0.9))}（${F.length} 手）・見えてから進むまで 中央 ${f0(q(all.filter((x) => Number.isFinite(x.first)).map((x) => x.lag - x.first), 0.5))}・90% ${f0(q(all.filter((x) => Number.isFinite(x.first)).map((x) => x.lag - x.first), 0.9))}`);
  for (const a of "URFDLB") {
    const s = all.filter((x) => x.axis === a);
    console.log(`  ${a}: ${s.length} 手・遅れ 中央 ${f0(q(s.map((x) => x.lag), 0.5))}・90% ${f0(q(s.map((x) => x.lag), 0.9))}・見えるまで ${f0(q(s.map((x) => x.first).filter(Number.isFinite), 0.5))}`);
  }
}, 600000);
