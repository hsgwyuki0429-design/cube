// 止めた後の待ちを縮める所（src/vision/refine.ts）: 後から通す控えの前向き（EngineOptions.deferDecoder）・後から作る 3D の材料（Refiner.deferMotion）が、
// その場で全部やったときと同じ結果になること。材料はマーカーの四隅（画像は描かない）を全部 Swift で読む入口（Refiner.fromNative）に通す
import { afterEach, describe, expect, it, vi } from "vitest";
import { stickerPipeline } from "../src/aruco/design";
import { ARUCO_REFS } from "../src/aruco/palette";
import { MOVE_NAMES, type Vec3, applyMoves, isSolved, parseMoves, solvedState } from "../src/cube/model";
import { ARUCO_OBSERVER } from "../src/track/observer";
import { type Camera, type MarkerObs, type Pose, expRot, facingCos, mulRR, projectPt } from "../src/track/shape/fit";
import { LatticeTracker } from "../src/track/shape/lattice";
import { type ShapeState, type SliceAngles, rotateAxis, solvedShape, stickerCorners, stickerLayer, stickerNormal, turnSlice } from "../src/track/shape/model";
import { REFINE_TIMING } from "../src/track/timing";
import type { CV } from "../src/vision/image";
import { Refiner } from "../src/vision/refine";
import { RefineClient } from "../src/vision/visionClient";

const cam: Camera = { f: 1100, cx: 640, cy: 360 };
const pose: Pose = { R: mulRR(expRot([0.45, 0, 0]), expRot([0, -0.5, 0])), t: [0.3, -0.2, 16] };

function markers(s: ShapeState, turn: SliceAngles | null): MarkerObs[] {
  const out: MarkerObs[] = [];
  for (let id = 0; id < 54; id++) {
    const X = stickerCorners(s, id, turn);
    const angle = turn ? turn.angle[stickerLayer(s, id, turn.axis) + 1] : 0;
    const n = angle ? rotateAxis(turn!.axis, angle, stickerNormal(s, id)) : stickerNormal(s, id);
    const c: Vec3 = [(X[0][0] + X[2][0]) / 2, (X[0][1] + X[2][1]) / 2, (X[0][2] + X[2][2]) / 2];
    if (facingCos(pose, c, n) < 0.3) continue;
    const corners = X.flatMap((p) => projectPt(cam, pose, p)!);
    out.push({ id, corners, side: Math.hypot(corners[2] - corners[0], corners[3] - corners[1]) });
  }
  return out;
}

// 揃ったキューブで U・R・F（U・R・F の面はカメラに見える）を 180ms ずつ、100ms あけて回すのを 240fps で
const SOLVE = "U R F U R F U";
const AXIS: Record<string, 0 | 1 | 2> = { R: 0, U: 1, F: 2 };
function feed(refiners: Refiner[]): void {
  const lattice = new LatticeTracker(cam);
  let s = solvedShape();
  const at = (t: number, turn: SliceAngles | null) => {
    const m = markers(s, turn);
    const out = lattice.step(t, m, []);
    for (const r of refiners) r.fromNative(t, m, out, 1280, 720, cam.f);
  };
  let t = 0;
  const hold = (ms: number) => {
    for (const to = t + ms; t < to; t += 1000 / 240) at(t, null);
  };
  hold(300);
  for (const m of SOLVE.split(" ")) {
    const t0 = t;
    for (; t < t0 + 180; t += 1000 / 240) at(t, { axis: AXIS[m], angle: [0, 0, (-(t - t0) / 180) * (Math.PI / 2)] });
    s = turnSlice(s, AXIS[m], 1, 1);
    hold(100);
  }
  hold(300);
}

const make = (over: Partial<ConstructorParameters<typeof Refiner>[1]> = {}) =>
  new Refiner(null as unknown as CV, {
    state: Array.from(solvedState()),
    refs: ARUCO_REFS,
    from: 0,
    to: Infinity,
    lattice: "only",
    native: true,
    engine: { observer: ARUCO_OBSERVER, timing: REFINE_TIMING, decoder: { beamWidth: 32, maxMovesPerStep: 3, rotationCost: 1.5 } },
    pipeline: stickerPipeline(),
    ...over,
  });

describe("止めた後の待ちを縮める（後回しにしても結果は同じ）", () => {
  const target = applyMoves(solvedState(), parseMoves(SOLVE));

  it("3D の材料を後から作っても、手順・時刻・材料は同じ", () => {
    const whole = make();
    const late = make();
    feed([whole, late]);
    late.deferMotion = true;
    const a = whole.result(target);
    const b = late.result(target);
    expect(a.moves.map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(SOLVE);
    expect(a.motionPending).toBeUndefined();
    expect(b.motionPending).toBe(true);
    // 先に返す分にも向きと 2 層回しの組は入っている（リザルト画面の 3D はこれで始められる）
    expect(b.motion!.poses).toEqual(a.motion!.poses);
    expect(b.motion!.wide).toEqual(a.motion!.wide);
    const { motion, ...ra } = a;
    const { motion: _, motionPending: __, ...rb } = b;
    expect(rb).toEqual(ra);
    expect(late.fullMotion()).toEqual(motion);
  }, 60000);

  it("控えの前向きは、使うときにためた観測を通して追いつく", () => {
    const r = make();
    feed([r]);
    expect(r.engine.decoder.observations).toBe(0);
    r.engine.catchUp();
    const n = r.engine.decoder.observations;
    expect(n).toBe(r.engine.observationLog.length);
    expect(r.engine.decoder.bestMoves().map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(SOLVE);
    // 2 回呼んでも通し直さない
    r.engine.catchUp();
    expect(r.engine.decoder.observations).toBe(n);
    const res = r.result(null);
    expect(res.moves.map((m) => MOVE_NAMES[m.move]).join(" ")).toBe(SOLVE);
    expect(res.solved).toBe(isSolved(target));
  }, 60000);
});

describe("RefineClient: 結果の後に届く 3D の材料", () => {
  afterEach(() => vi.unstubAllGlobals());

  // 送られたものを覚え、返事はテストから送る Worker の代わり
  class FakeWorker {
    static last: FakeWorker;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    terminated = false;
    constructor() {
      FakeWorker.last = this;
    }
    postMessage(m: { type: string }): void {
      if (m.type === "init") queueMicrotask(() => this.reply({ type: "ready", opencv: true }));
    }
    reply(data: unknown): void {
      this.onmessage?.({ data });
    }
    terminate(): void {
      this.terminated = true;
    }
  }
  const start = async () => {
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("window", globalThis);
    const client = new RefineClient();
    const id = (await client.startStream(() => {}))!;
    const got: unknown[] = [];
    const result = client.endStream(id, 0, null, undefined, undefined, undefined, (m) => got.push(m));
    return { client, id, got, result, worker: FakeWorker.last };
  };

  it("材料が届くまで Worker を閉じず、届いたら閉じる", async () => {
    const { client, id, got, result, worker } = await start();
    worker.reply({ type: "refine-result", id, result: { motionPending: true } });
    await result;
    client.closeIfIdle();
    expect(worker.terminated).toBe(false);
    worker.reply({ type: "refine-motion", id, motion: { poses: [], curves: [] } });
    expect(got).toEqual([{ poses: [], curves: [] }]);
    expect(worker.terminated).toBe(true);
  });

  it("届く前に Worker を閉じたら null を 1 回だけ渡す。後から届かない結果ならすぐ null", async () => {
    const a = await start();
    a.worker.reply({ type: "refine-result", id: a.id, result: { motionPending: true } });
    await a.result;
    a.client.close();
    expect(a.got).toEqual([null]);
    const b = await start();
    b.worker.reply({ type: "refine-result", id: b.id, result: {} });
    await b.result;
    expect(b.got).toEqual([null]);
    b.client.closeIfIdle();
    expect(b.worker.terminated).toBe(true);
  });
});
