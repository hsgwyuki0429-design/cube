// 遅らせて流すライブの 3D の見せ方（遅れ・手の長さ。src/ui/liveAhead.ts）を比べる。liveSwift の LS_DUMP が書いた前向き・多数決の途中を、
// 実機で測った届く遅れ（書き出しの liveShown.lag）で届けて、本体と同じ部品（LiveBlend・AheadTurns）で 1 秒 60 枚流す。15 本で 8 秒ほど
//   PACE_DIR=LS_DUMP のフォルダ（lags.json = 書き出しごとの liveShown.lag も置く）PACE='{"名前":{"delay":300}}'
//     npx vitest run -c vitest.debug.config.ts tests/debug/livePace.debug.test.ts --silent=false
// PACE の中身は Policy。PACE_ONLY=正規表現・PACE_EACH=1（1 本ごと）・PACE_WHY=1（飛んだ所）・PACE_BAD=1（0.1 秒より長く違う絵だった所）
import { readFileSync, readdirSync } from "node:fs";
import { deserialize } from "node:v8";
import { it } from "vitest";
import { MOVE_NAMES, applyMove, statesEqual } from "../../src/cube/model";
import { type AheadOptions, AheadTurns, DEFAULT_AHEAD } from "../../src/ui/liveAhead";
import { LiveBlend } from "../../src/ui/liveBlend";
import type { DelayInput } from "../../src/ui/liveDelay";
import type { ForwardShow } from "../../src/vision/refine";

interface Dump {
  fwd: ForwardShow[];
  team: ({ T: number } & DelayInput)[];
  truth: { move: number; start: number; end: number }[];
  start: number[];
  s0: number;
  s1: number;
}
interface Policy extends Partial<AheadOptions> {
  delay: number;
  ideal?: number; // 前向きがいつもこの遅れ（ms）で届くとしたら
}
const TEAM_LAG = 30;
const EVERY = 45;

function run(d: Dump, p: Policy, lags: number[], warm: number) {
  const start = Uint8Array.from(d.start);
  const blend = new LiveBlend(start, 300);
  const turns = new AheadTurns(start, { ...DEFAULT_AHEAD, ...p });
  const S: Uint8Array[] = [start];
  for (const m of d.truth) S.push(applyMove(S[S.length - 1], m.move));
  const face = (m: { move: number }) => Math.floor(m.move / 3);
  const ok = (from: number, to: number, x: Uint8Array): boolean => {
    let a = 0;
    while (a < d.truth.length && d.truth[a].end <= from) a++;
    let b = a;
    while (b < d.truth.length && d.truth[b].start <= to) b++;
    const free = d.truth.slice(a, b);
    const walk = (k: number, s: Uint8Array, skip: number[]): boolean => {
      if (statesEqual(s, x)) return true;
      if (k === free.length) return false;
      const f = face(free[k]);
      if (skip.every((g) => g !== f && g % 3 === f % 3) && walk(k + 1, applyMove(s, free[k].move), skip)) return true;
      return walk(k + 1, s, [...skip, f]);
    };
    return walk(0, S[a], []);
  };
  let i = 0;
  let j = 0;
  let k = 0;
  let nextMsg = d.s0 - 300;
  const shown: { move: number; from: number; to: number }[] = [];
  let jumps = 0;
  let undone = 0;
  let undoK = 0;
  const why: string[] = [];
  const bads: string[] = [];
  let badRun = 0;
  let badFrom = 0;
  let shownPrev: Uint8Array = start;
  let bad = 0;
  let n = 0;
  let last: Uint8Array = start;
  const FR = 1000 / 60;
  for (let now = d.s0 - 300; now < d.s1 + 300; now += FR) {
    while (nextMsg <= now) {
      const lag = p.ideal ?? lags[(warm + k++) % lags.length];
      const costs: ForwardShow["costs"] = [];
      let f: ForwardShow | null = null;
      for (; i < d.fwd.length && d.fwd[i].t <= nextMsg - lag; i++) costs.push(...(f = d.fwd[i]).costs);
      if (f) blend.pushForward({ ...f, costs }, d.start);
      nextMsg += EVERY;
    }
    for (; j < d.team.length && d.team[j].T <= now - TEAM_LAG; j += 3) blend.push(d.team[j], d.team[j].T);
    const clock = now - p.delay;
    const from = d.s0 - 300;
    const s = turns.step(Math.max(from, clock), (x) => blend.at(Math.max(from, x)));
    if (now < d.s0 || now > d.s1) {
      shownPrev = Uint8Array.from(s.state);
      continue;
    }
    n++;
    if (s.jump) {
      jumps++;
      const near = (ms: { move: number; t: number }[]) => ms.filter((m) => m.t > clock - 700 && m.t < clock + 400).map((m) => `${MOVE_NAMES[m.move]}@${(m.t - clock).toFixed(0)}`).join(" ");
      const idx = (x: Uint8Array) => S.flatMap((s, i) => (statesEqual(s, x) ? [i] : [])).join("/") || "なし";
      const f = d.fwd[Math.max(0, i - 1)];
      why.push(`${((clock - d.truth[0].start) / 1000).toFixed(2)}秒 ${blend.lost ? "多数決" : "前向き"} 前の絵 ${idx(shownPrev)} → ${idx(s.state)} | 本当 ${near(d.truth.map((m) => ({ move: m.move, t: m.end })))} | 前向き ${near(f.moves)} | 食い違い ${d.fwd.slice(Math.max(0, i - 200), i).flatMap((g) => g.costs).filter((c) => c.cost >= 1.5).map((c) => `${(c.t - clock).toFixed(0)}:${c.cost.toFixed(1)}`).join(" ")} | 見せた ${shown.slice(-4).map((x) => `${MOVE_NAMES[x.move]}@${(x.to - now).toFixed(0)}`).join(" ")}`);
    }
    if (s.undo) {
      undone++;
      undoK += s.turn!.k;
      shown.pop();
    }
    if (s.turn && s.began) shown.push({ move: s.turn.move, from: now, to: now });
    if (s.turn && shown.length) shown[shown.length - 1].to = now + FR;
    if (!ok(now - 450, now + 60, s.state)) {
      bad++;
      if (badRun++ === 0) badFrom = now;
    } else {
      if (badRun > 6) {
        const near = (ms: { move: number; t: number }[]) => ms.filter((m) => m.t > badFrom - 900 && m.t < now + 100).map((m) => `${MOVE_NAMES[m.move]}@${(m.t - badFrom + p.delay).toFixed(0)}`).join(" ");
        const early = [100, 200, 300].some((e) => ok(badFrom + 60, badFrom + 60 + e, last));
        const late = [150, 300, 600].find((e) => ok(badFrom - 450 - e, badFrom, last));
        bads.push(`悪い ${((badFrom - p.delay - d.truth[0].start) / 1000).toFixed(2)}秒 から ${(now - badFrom).toFixed(0)}ms ${blend.lost ? "多数決" : "前向き"} ${early ? "早い" : late ? `遅い${late}` : "違う"} | 本当 ${near(d.truth.map((m) => ({ move: m.move, t: m.end })))} | 前向き ${near(d.fwd[Math.max(0, i - 1)].moves)}`);
      }
      badRun = 0;
    }
    last = s.state;
    shownPrev = Uint8Array.from(s.state);
  }
  // 出した手と本当の手を並びの順に突き合わせる（同じ軸の続いた手は、面ごとに 1 つにまとめる）
  const merge = (ms: { move: number; from: number; to: number }[]) => {
    const out: typeof ms = [];
    for (let i = 0; i < ms.length; ) {
      const axis = face(ms[i]) % 3;
      const g: (typeof ms)[] = [[], []];
      for (; i < ms.length && face(ms[i]) % 3 === axis && (!g[0].length && !g[1].length || ms[i].from - ms[i - 1].to < 400); i++) g[ms[i].move < 9 ? 0 : 1].push(ms[i]);
      out.push(
        ...g
          .flatMap((x, side) => {
            const n = x.reduce((a, m) => a + (m.move % 3) + 1, 0) % 4;
            return n ? [{ move: (axis + side * 3) * 3 + n - 1, from: x[0].from, to: x[x.length - 1].to }] : [];
          })
          .sort((a, b) => a.to - b.to),
      );
    }
    return out;
  };
  const raw = shown;
  const shownM = merge(raw);
  const T = merge(d.truth.map((m) => ({ move: m.move, from: m.start, to: m.end })));
  const W = T.length + 1;
  const D = new Float64Array((shownM.length + 1) * W);
  const fit = (a: (typeof shown)[0], b: (typeof shown)[0]) => a.move === b.move && a.to > b.to - 300 && a.to < b.to + 700;
  for (let a = 1; a <= shownM.length; a++) for (let b = 1; b < W; b++) D[a * W + b] = Math.max(D[(a - 1) * W + b], D[a * W + b - 1], fit(shownM[a - 1], T[b - 1]) ? D[(a - 1) * W + b - 1] + 1 : 0);
  const late: number[] = [];
  const pace: number[] = [];
  let prev: [number, number] | null = null;
  const pairs: [number, number][] = [];
  for (let a = shownM.length, b = T.length; a && b; ) {
    if (D[a * W + b] === D[(a - 1) * W + b]) a--;
    else if (D[a * W + b] === D[a * W + b - 1]) b--;
    else pairs.push([--a, --b]);
  }
  for (const [a, b] of pairs.reverse()) {
    late.push(shownM[a].to - T[b].to);
    if (prev && prev[1] === b - 1) pace.push(Math.abs(shownM[a].to - shownM[prev[0]].to - (T[b].to - T[prev[1]].to)));
    prev = [a, b];
  }
  return { hit: pairs.length, truth: T.length, extra: shownM.length - pairs.length, jumps, bad: (100 * bad) / n, bads, late, pace, dur: raw.map((x) => x.to - x.from), why, undone, undoK, raw: raw.reduce((a, x) => a + (x.move % 3 === 1 ? 2 : 1), 0) - d.truth.reduce((a, x) => a + (x.move % 3 === 1 ? 2 : 1), 0), end: statesEqual(last, S[S.length - 1]) };
}

it("比べる", () => {
  const dir = process.env.PACE_DIR!;
  const lags = JSON.parse(readFileSync(`${dir}/lags.json`, "utf8")) as number[][];
  const files = readdirSync(dir).filter((f) => f.endsWith(".v8") && (!process.env.PACE_ONLY || new RegExp(process.env.PACE_ONLY).test(f)));
  const dumps = files.map((f) => deserialize(readFileSync(`${dir}/${f}`)) as Dump);
  const all = JSON.parse(process.env.PACE ?? '{"300":{"delay":300}}') as Record<string, Policy>;
  const q = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
  for (const [name, p] of Object.entries(all)) {
    const rs = dumps.flatMap((d) => [0, 1, 2, 3].map((s) => run(d, p, lags[(s * 3 + 1) % lags.length], 60 + 40 * s)));
    const sum = (f: (r: (typeof rs)[0]) => number) => rs.reduce((a, r) => a + f(r), 0);
    const late = rs.flatMap((r) => r.late);
    const pace = rs.flatMap((r) => r.pace);
    const dur = rs.flatMap((r) => r.dur);
    console.log(
      `${name.padEnd(22)} 手の遅れ 中央 ${q(late, 0.5).toFixed(0)} 90% ${q(late, 0.9).toFixed(0)}・間隔のずれ 中央 ${q(pace, 0.5).toFixed(0)} 90% ${q(pace, 0.9).toFixed(0)}・回す長さ 10% ${q(dur, 0.1).toFixed(0)} 中央 ${q(dur, 0.5).toFixed(0)}・手 ${((100 * sum((r) => r.hit)) / sum((r) => r.truth)).toFixed(1)}%・余分 ${(sum((r) => r.extra) / rs.length).toFixed(2)}・回しすぎ ${(sum((r) => r.raw) / rs.length).toFixed(1)}・飛ぶ ${(sum((r) => r.jumps) / rs.length).toFixed(2)}・戻す ${(sum((r) => r.undone) / rs.length).toFixed(2)}（${(sum((r) => r.undoK) / Math.max(1, sum((r) => r.undone))).toFixed(2)}）・違う ${(sum((r) => r.bad) / rs.length).toFixed(2)}%・終わり ${sum((r) => (r.end ? 1 : 0))}/${rs.length}`,
    );
    if (process.env.PACE_WHY) files.forEach((f, i) => rs[i * 4].why.forEach((w) => console.log(`   ${f.slice(9, 15) || f} 飛んだ ${w}`)));
    if (process.env.PACE_BAD) files.forEach((f, i) => rs[i * 4].bads.forEach((w) => console.log(`   ${f.slice(9, 15) || f} ${w}`)));
    if (process.env.PACE_EACH) files.forEach((f, i) => console.log(`   ${f.slice(9, 15)} ${rs.slice(i * 4, i * 4 + 4).map((r) => `飛${r.jumps} 余${r.extra} 違${r.bad.toFixed(1)}`).join(" | ")}`));
  }
}, 600000);
