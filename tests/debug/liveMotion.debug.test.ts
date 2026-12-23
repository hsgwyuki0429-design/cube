// 遅らせて流すライブの 3D の動き（src/ui/liveAhead.ts）を、実機の書き出しで前の見せ方（DelayedShow + GyroFilter）と比べる（docs/history.md の「ライブの 3D の動き」）。
//   LM_VIDEO=書き出し.mp4（Swift の読み入り。コンマで並べる）npx vitest run -c vitest.debug.config.ts tests/debug/liveMotion.debug.test.ts --silent=false
// 出すもの（どちらも 1 秒 60 枚・計測の間だけ）: 傾きのずれ（精密解析の後の向き = リザルト画面の 3D の向きと比べる。見せる時刻は遅れの分を引いてそろえる）・
// 1 枚で動いた角度・本当の状態と同じ絵の時間（60ms まで。回している間は前の状態と数える）・回して見せた手・飛んだ回数・1 枚の計算の時間（Node）
// LM_DELAY=300（遅れ）・LM_FWDLAG=90（前向きが届く遅れ。端末が熱いと 200〜600）・LM_LIVELAG=30（ライブの読みが届く遅れ）
import { Quaternion } from "three";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { StartDetector } from "../../src/app/startDetect";
import { type Mat3, ORIENTATIONS, applyMove, applyMoves, moveIndex, mul, parseMoves, solvedState, statesEqual } from "../../src/cube/model";
import { solveShow } from "../../src/cube/solveShow";
import { solveStats } from "../../src/cube/solveStats";
import { TrackerEngine } from "../../src/track/engine";
import { ARUCO_OBSERVER } from "../../src/track/observer";
import { decodeLat } from "../../src/track/shape/latticeWire";
import { NativeLive } from "../../src/track/shape/nativeLive";
import { sightFrame } from "../../src/track/sight";
import { slotsPlausible } from "../../src/track/slotCheck";
import { DEFAULT_GYRO, GyroFilter } from "../../src/ui/gyro";
import { AheadShowing, type PoseRead } from "../../src/ui/liveAhead";
import { LiveBlend } from "../../src/ui/liveBlend";
import { type DelayInput, DelayedShow } from "../../src/ui/liveDelay";
import { replayMoves } from "../../src/ui/replayMoves";
import { orderedSlotJump } from "../../src/vision/arucoFrame";
import { frameReading } from "../../src/vision/pipeline";
import { FocalTracker, rotationAngle } from "../../src/vision/pose";
import { type ForwardShow, Refiner } from "../../src/vision/refine";
import { matToQuat } from "../../src/ui/cubeScene";
import { SimScene } from "../liveShowSim";
import { liveEngineOptions } from "./liveReplay.debug.test";
import { loadExport, loadNativeReads } from "./lib/recording";

const env = process.env;
const DELAY = Number(env.LM_DELAY ?? 300);
const FWD_LAG = Number(env.LM_FWDLAG ?? 90);
const LIVE_LAG = Number(env.LM_LIVELAG ?? 30);
const DT = 1000 / 60;
const DEG = 180 / Math.PI;

interface Live {
  updates: { t: number; u: DelayInput }[];
  forwards: ForwardShow[];
  poses: (PoseRead & { orient: number })[];
  begin: number; // ソルブ中の推定に切り替えた時刻 = 遅らせて流し始める時刻
}

// 本体の ?nativelive=blend と同じ通し方（vision.worker.ts の trackInner・精密解析の前向き）
function runLive(file: string, start: Uint8Array, from: number, to: number, offsetMs: number): Live {
  const lat = decodeLat(loadNativeReads(file)!, offsetMs).filter((f) => f.t > from - 6000 && f.t < to);
  const [w, h] = [lat[0].cam.cx * 2, lat[0].cam.cy * 2];
  const engine = new TrackerEngine(start, ARUCO_REFS, liveEngineOptions());
  engine.setOptions({ pieces: false, liveTeam: true });
  const starter = new StartDetector();
  const native = new NativeLive(15);
  const order = {};
  const focal = new FocalTracker();
  const refiner = new Refiner(null as never, { state: Array.from(start), refs: ARUCO_REFS, from: -Infinity, to: Infinity, lattice: "only", native: true, latticeQuads: false, forwardShow: true, engine: { observer: ARUCO_OBSERVER } });
  const out: Live = { updates: [], forwards: [], poses: [], begin: 0 };
  let last = -Infinity;
  let prev: { t: number; M: Mat3 } | null = null;
  for (const f of lat) {
    if (f.t >= from - 300 || f.t - last >= 60) {
      last = f.t;
      refiner.fromNative(f.t, f.markers, f.out, w, h, f.cam.f);
      const s = refiner.takeForward();
      if (s) out.forwards.push(s);
    }
    for (const g of native.read([f], !!engine.team)) {
      const seen = (r: typeof g.result) => (r.faces.length ? sightFrame(g.t, r) : undefined);
      if (g.extra) {
        const s = seen(g.result);
        engine.pushExtra(g.t, s && slotsPlausible(s) ? s : undefined, g.turning);
        continue;
      }
      const res = orderedSlotJump(order, g.result.faces, g.t) ? { ...g.result, faces: [] } : g.result;
      const sight = seen(res);
      const r0 = frameReading(g.t, res);
      const r = sight && !slotsPlausible(sight) ? { ...r0, faces: [] } : r0;
      if (!out.begin) starter.frame(r.t, sight, start);
      const u = engine.push(r, sight);
      if (!out.begin && u && starter.push(u, 0, r.t) !== null) {
        engine.setOptions({ pieces: {} });
        out.begin = r.t;
      }
      if (u) out.updates.push({ t: r.t, u });
      const p = r.faces.length ? focal.estimate(res.faces, w, h) : null;
      if (!p || p.err >= Math.max(4, w / 100)) continue;
      const M = prev && r.t - prev.t < 1500 ? prev.M : null;
      const orient = engine.frameOrient(r, engine.labelsOf(r), M ? (o) => (0.9 * rotationAngle([...mul(p.R as Mat3, ORIENTATIONS[o])], [...M])) / Math.PI : undefined);
      prev = { t: r.t, M: mul(p.R as Mat3, ORIENTATIONS[orient]) };
      out.poses.push({ t: r.t, R: p.R, orient, marks: (sight?.faces ?? []).flatMap((x) => x.ids.flatMap((id, c): [number, number][] => (id >= 0 ? [[x.slot * 9 + c, id]] : []))) });
    }
  }
  return out;
}

const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];
const spread = (a: number[]) => [0.5, 0.9, 0.99].map((p) => q(a, p).toFixed(1)).join("・");

it("動きを比べる", () => {
  for (const file of (env.LM_VIDEO ?? "").split(",").filter(Boolean)) {
    // biome-ignore lint/suspicious/noExplicitAny: 書き出しの中身
    const meta = loadExport(file) as any;
    const start = Uint8Array.from(meta.analysis.input.state);
    const ref = meta.analysis.result.moves as { move: number; start: number; end: number }[];
    const [s0, s1] = [ref[0].start, ref[ref.length - 1].end];
    const live = runLive(file, start, s0, s1 + 1000, meta.nativeReads.offsetMs);
    // 精密解析の後の向き（リザルト画面の「手順の向き」と同じ）
    const sv = meta.solve;
    const ids = sv.moves.map((m: { m: string }) => moveIndex(m.m));
    const st = applyMoves(solvedState(), parseMoves(sv.scramble));
    const stats = solveStats({ startState: st, moves: sv.moves.map((x: { s: number; t: number; o: number }, i: number) => ({ move: ids[i], start: x.s, end: x.t, orient: x.o })) });
    const show = solveShow({ start: st, moves: replayMoves(sv.moves, ids), timeMs: sv.timeMs, crossFace: stats.crossFace, poses: sv.motion.poses, wide: sv.motion.wide }, (stats.phases ?? []).map((p) => p.to));
    const tilt = new Quaternion().fromArray(show.tilt!);
    const bodyAt = (t: number) => tilt.clone().multiply(new Quaternion().fromArray(show.body[Math.min(show.body.length - 1, Math.max(0, Math.round((t - s0) / 20)))], 1));
    const S: Uint8Array[] = [start];
    for (const m of ref) S.push(applyMove(S[S.length - 1], m.move));
    const right = (x: Uint8Array, t: number) => S.some((s, j) => (j === 0 || ref[j - 1].start <= t) && (j === ref.length || ref[j].end > t - 60) && statesEqual(s, x));

    const blends = [new LiveBlend(start, DELAY), new LiveBlend(start, DELAY)];
    const old = { show: new DelayedShow(start, DELAY, live.begin, blends[0]), scene: new SimScene(start), gyro: new GyroFilter({ ...DEFAULT_GYRO, minCutoff: 0.5, beta: 2.2, predictMs: 0 }), q: new Quaternion() };
    const ahead = new AheadShowing(start, DELAY, live.begin, blends[1]);
    let shownQ = new Quaternion();
    const events = [
      ...live.forwards.map((f) => ({ at: f.t + FWD_LAG, run: () => blends.forEach((b) => b.pushForward(f, Array.from(start))) })),
      ...live.updates.map(({ t, u }) => ({ at: t + LIVE_LAG, run: () => blends.forEach((b) => b.push(u, t)) })),
      ...live.poses.map((p) => ({ at: p.t + LIVE_LAG, run: () => ahead.pushPose(p) })),
    ].sort((a, b) => a.at - b.at);
    const sum = [0, 1].map(() => ({ off: [] as number[], step: [] as number[], same: 0 }));
    let [i, k, n, cost, cur, pend] = [0, 0, 0, 0, -1, -1];
    for (let now = live.begin; now < s1 + DELAY; now += DT) {
      for (; i < events.length && events[i].at <= now; i++) events[i].run();
      const t = now - DELAY;
      // 前の見せ方（LiveCube3D の遅らせる形と同じ）
      old.show.apply(old.scene, now);
      old.scene.advance(now);
      for (; k < live.poses.length && live.poses[k].t <= t; k++) {
        const p = live.poses[k];
        if (cur >= 0 && p.orient !== cur && pend !== p.orient) {
          pend = p.orient;
          continue;
        }
        cur = pend = p.orient;
        old.gyro.push(matToQuat(mul(p.R as Mat3, ORIENTATIONS[p.orient])), now);
      }
      const was = [old.q.clone(), shownQ.clone()];
      const target = old.gyro.target(now);
      if (target) old.q.slerp(target, 1 - Math.exp(-DT / 85));
      const c0 = performance.now();
      const f = ahead.frame(now, DT, shownQ);
      cost += performance.now() - c0;
      if (f.q) shownQ = f.q.clone();
      if (t < s0) continue;
      n++;
      const want = bodyAt(t);
      [old.q, shownQ].forEach((x, j) => {
        sum[j].off.push(x.angleTo(want) * DEG);
        sum[j].step.push(x.angleTo(was[j]) * DEG);
        if (right(j ? f.state : old.scene.getState(), t)) sum[j].same++;
      });
    }
    const jumps = (x: { state?: string }[]) => x.slice(1).filter((e) => e.state).length;
    console.log(`${file.split("/").pop()}（本当の手 ${ref.length}・遅れ ${DELAY}ms・前向きの遅れ ${FWD_LAG}ms）`);
    sum.forEach((x, j) => {
      const turns = j ? ahead.log.shown.filter((e) => e.moves).length : old.scene.log.filter((e) => !e.instant).length;
      console.log(`  ${j ? "いま" : "前  "}: 傾きのずれ 中央・9 割・99% ${spread(x.off)}°・40° より大きい ${((100 * x.off.filter((d) => d > 40).length) / n).toFixed(1)}%・1 枚の動き ${spread(x.step)}°・本当の状態と同じ ${((100 * x.same) / n).toFixed(1)}%・回した手 ${turns}・飛んだ ${jumps((j ? ahead : old.show).log.shown)}${j ? `・計算 ${(cost / n).toFixed(3)}ms/枚` : ""}`);
    });
  }
}, 600000);
