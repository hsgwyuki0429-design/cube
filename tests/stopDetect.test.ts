// タイマーの停止の判定（src/app/stopDetect.ts）: 読めたステッカーが全部「揃ったときの自分の場所」にいる見え方（10 枚以上）が 0.2 秒
// 続いたら止める。PLL の途中（色は揃って見える面がある）では止めない。1 面だけ見えていても、追跡も揃いなら止める
import { beforeAll, describe, expect, it } from "vitest";
import { StopDetector } from "../src/app/stopDetect";
import { invertMoves, parseMoves } from "../src/cube/model";
import { solvedView } from "../src/track/homeView";
import type { SightFrame } from "../src/track/sight";
import type { CV } from "../src/vision/image";
import { loadTestOpenCv } from "./cv";
import { EYES, at, sightOf } from "./sightRender";

let cv: CV;
let solved: SightFrame;
let solvedTop: SightFrame;
let solvedUp: SightFrame; // auf と同じ所から見た揃い
let solvedFront: SightFrame;
let tperm: SightFrame; // T-perm の前（上の段の 2 組が入れ替わっている）
let tpermFront: SightFrame;
let auf: SightFrame;
let frontTurned: SightFrame; // F の前（正面だけ見えると面の色は揃って見えるが、ステッカーが 90° 回っている）
beforeAll(async () => {
  cv = await loadTestOpenCv();
  solved = sightOf(cv, "", 0, EYES.three);
  solvedTop = sightOf(cv, "", 5, EYES.top);
  solvedFront = sightOf(cv, "", 0, EYES.front);
  const t = invertMoves(parseMoves("R U R' U' R' F R2 U' R' U' R U R' F'"));
  tperm = sightOf(cv, t, 0, EYES.three);
  tpermFront = sightOf(cv, t, 0, EYES.front);
  solvedUp = sightOf(cv, "", 0, EYES.top);
  auf = sightOf(cv, "U'", 0, EYES.top);
  frontTurned = sightOf(cv, "F'", 0, EYES.front);
}, 120000);

function run(d: StopDetector, frames: SightFrame[], t0: number, dt = 33): (number | null)[] {
  return frames.map((s, i) => d.frame(t0 + i * dt, at(s, t0 + i * dt)));
}

describe("StopDetector", () => {
  it("揃った見え方が 0.2 秒続いたら、見え始めた時刻で止める", () => {
    const d = new StopDetector();
    const out = run(d, [tperm, solved, solved, solved, solved, solved, solved, solved, solved], 1000);
    const k = out.findIndex((x) => x !== null);
    expect(k).toBeGreaterThan(0);
    expect(1000 + k * 33 - 1033).toBeGreaterThanOrEqual(200);
    expect(out[k]).toBe(1033);
    // 記録に残す理由: ID・揃いの場所にいた最少の枚数・面の数・続いたフレーム・決めるまで
    expect(d.why).toMatchObject({ how: "ids", frames: k, hold: (k - 1) * 33 });
    expect(d.why!.home).toBeGreaterThanOrEqual(10);
    expect(d.why!.faces).toBeGreaterThanOrEqual(2);
  });

  it("持ち替えながらでも（姿勢が違っても）揃いなら止める", () => {
    const d = new StopDetector();
    const out = run(d, [solved, solvedTop, solved, solvedTop, solved, solvedTop, solved, solvedTop], 1000);
    expect(out.some((x) => x !== null)).toBe(true);
  });

  it("PLL の途中・AUF では止めない（色は揃って見える面があっても）", () => {
    const d = new StopDetector();
    expect(run(d, Array(20).fill(tperm), 2000).every((x) => x === null)).toBe(true);
    expect(run(d, Array(20).fill(auf), 3000).every((x) => x === null)).toBe(true);
    // 正面だけが見えている（T-perm の前は正面の上の段が入れ替わっているので食い違う）
    expect(run(d, Array(20).fill(tpermFront), 4000).every((x) => x === null)).toBe(true);
  });

  it("揃いの間に食い違うフレームが 1 枚でもあればやり直す", () => {
    const d = new StopDetector();
    const out = run(d, [solved, solved, solved, solved, tperm, ...Array(10).fill(solved)], 5000);
    const k = out.findIndex((x) => x !== null);
    expect(out[k]).toBe(5000 + 5 * 33);
  });

  it("1 面だけ（正面）では数が足りずに止めないが、追跡も揃いなら止める", () => {
    const d = new StopDetector();
    expect(run(d, Array(20).fill(solvedFront), 6000).every((x) => x === null)).toBe(true);
    expect(d.trackedSolved(6000 + 19 * 33)).toBe(true);
    expect(d.why).toMatchObject({ how: "tracked", faces: 1 });
    // 追跡が揃いでも、見え方が揃いと食い違えば止めない
    run(d, [tpermFront], 7000);
    expect(d.trackedSolved(7000)).toBe(false);
    // 見え方が古い（300ms より前）
    run(d, [solvedFront], 8000);
    expect(d.trackedSolved(8500)).toBe(false);
  });

  it("揃いが落ち着いたフレーム: 食い違うフレームが 2 枚続くか、カメラを向いた面が回ったら区間を切る", () => {
    const d = new StopDetector();
    run(d, [solved, solved, tperm, tperm, solved, solved], 1000);
    expect(d.settledAt()).toBe(1000 + 4 * 33);
    // 1 枚だけの食い違い（持ち替えの途中の読み違い）では切らない
    const d2 = new StopDetector();
    run(d2, [solved, solved, tperm, solved, solved], 1000);
    expect(d2.settledAt()).toBe(1000);
    // 正面だけ: F の前も面の色は揃って見える（止める判定は数が足りずに止めない）。F を回したら（ステッカーが 90° 回った）そこから
    const d3 = new StopDetector();
    expect(d3.frame(1000, at(frontTurned, 1000))).toBe(null);
    run(d3, [frontTurned, frontTurned, solvedFront, solvedFront], 1000);
    expect(d3.settledAt()).toBe(1000 + 2 * 33);
    d3.reset();
    expect(d3.settledAt()).toBe(null);
  });

  it("oneFaceMs: 追跡の揃いの見え方が 1 面だけなら、落ち着いたまま待ってから止める", () => {
    const d = new StopDetector({ oneFaceMs: 400 });
    run(d, Array(3).fill(solvedFront), 1000);
    expect(d.trackedSolved(1066)).toBe(false);
    run(d, Array(5).fill(solvedFront), 1099);
    expect(d.trackedReady()).toBe(false);
    run(d, Array(10).fill(solvedFront), 1264);
    expect(d.trackedReady()).toBe(true);
    expect(d.why).toMatchObject({ how: "tracked", faces: 1 });
    expect(d.why!.oneFace).toBeGreaterThanOrEqual(400);
    // 待っている間にカメラを向いた面が回った（最後の手はまだだった）: 待つのをやめる
    const e = new StopDetector({ oneFaceMs: 400 });
    run(e, Array(3).fill(frontTurned), 1000);
    expect(e.trackedSolved(1066)).toBe(false);
    run(e, [...Array(3).fill(frontTurned), ...Array(20).fill(solvedFront)], 1099);
    expect(e.trackedReady()).toBe(false);
    // 追跡が揃っていない状態になっても待つのをやめる
    const f = new StopDetector({ oneFaceMs: 400 });
    run(f, Array(3).fill(solvedFront), 1000);
    f.trackedSolved(1066);
    f.trackedUnsolved();
    run(f, Array(20).fill(solvedFront), 1099);
    expect(f.trackedReady()).toBe(false);
    // 2 面が揃って見えていれば待たない
    const g = new StopDetector({ oneFaceMs: 400 });
    run(g, [solved], 1000);
    expect(g.trackedSolved(1000)).toBe(true);
  });

  it("1 つの層（上の面と横の 1 段）しか見えないときは 0.6 秒待ち、その間に面が回ったらやり直す", () => {
    // 上の段のステッカーだけ残す: AUF の前でも同じ見え方になる
    const top = (s: SightFrame): SightFrame => ({ ...s, faces: s.faces.map((f) => ({ ...f, ids: f.ids.map((id) => (id < 9 || (Math.floor(id / 9) % 3 !== 0 && id % 9 < 3) ? id : -1)) })).filter((f) => f.ids.some((id) => id >= 0)) });
    const one = top(auf); // U を回す前
    expect(solvedView(one)).toMatchObject({ ok: true, oneLayer: true });
    expect(solvedView(solvedUp).oneLayer).toBe(false);
    const d = new StopDetector();
    const out = run(d, Array(25).fill(one), 1000);
    const k = out.findIndex((x) => x !== null);
    expect(k * 33).toBeGreaterThanOrEqual(600);
    expect(out[k]).toBe(1000);
    const turned0 = top(solvedUp);
    // ほかの層も揃いの場所に見えたら、いつもの 0.2 秒
    const d2 = new StopDetector();
    expect(run(d2, [...Array(4).fill(turned0), ...Array(9).fill(solvedUp)], 1000).some((x) => x !== null)).toBe(true);
    // 途中で上の面が画像の上で 90° 回った（最後の AUF）: 回った後から数える
    const turned = top(solvedUp);
    const d3 = new StopDetector();
    const out3 = run(d3, [...Array(10).fill(one), ...Array(25).fill(turned)], 1000);
    expect(out3.find((x) => x !== null)).toBe(1000 + 10 * 33);
  });
});
