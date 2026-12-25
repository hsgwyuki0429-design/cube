// 遅らせて流すライブの 3D の動き（src/ui/liveAhead.ts）: 実際に回し終わった時刻に回し終わる・一瞬の読み違いを見せない・傾きの読み違いで跳ばない
import { Quaternion } from "three";
import { describe, expect, it } from "vitest";
import { ORIENTATIONS, VIEW, applyMoves, mul, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { stickerIds } from "../src/cube/stickers";
import { AheadShowing, AheadTurns, DEFAULT_AHEAD, PoseTape } from "../src/ui/liveAhead";
import { matToQuat } from "../src/ui/cubeScene";

const st = (alg: string) => applyMoves(solvedState(), parseMoves(alg));
const line = (steps: [number, string][]) => (t: number) => st([...steps].reverse().find(([at]) => at <= t)?.[1] ?? "");

// 16ms ごとに進め、回した手（始め・終わり）と飛んだ回数
function play(at: (t: number) => Uint8Array, until: number) {
  const a = new AheadTurns(solvedState());
  const turns: { move: number; from: number; to: number }[] = [];
  let jumps = 0;
  let last: Uint8Array = solvedState();
  for (let t = 0; t <= until; t += 16) {
    const s = a.step(t, at);
    if (s.jump) jumps++;
    if (s.began) turns.push({ move: s.turn!.move, from: t, to: t });
    else if (s.turn) turns[turns.length - 1].to = t;
    last = s.state;
  }
  return { turns, jumps, last };
}

describe("AheadTurns", () => {
  it("手は、その手の後の状態を見た時刻に回し終わる", () => {
    const r = play(line([[1000, "R"]]), 1500);
    expect(r.turns.map((x) => x.move)).toEqual(parseMoves("R"));
    expect(r.turns[0].from).toBeGreaterThan(1000 - DEFAULT_AHEAD.quarterMs - 20);
    expect(r.turns[0].from).toBeLessThan(1000 - DEFAULT_AHEAD.quarterMs + 40);
    expect(Math.abs(r.turns[0].to - 1000)).toBeLessThan(20);
  });

  it("続けて速く回しても、溜めずに全部回す", () => {
    const r = play(line([[1000, "R"], [1080, "R U"], [1160, "R U R'"], [1240, "R U R' U'"]]), 1600);
    expect(r.turns.map((x) => x.move)).toEqual(parseMoves("R U R' U'"));
    expect(Math.abs(r.turns[3].to - 1240)).toBeLessThan(40);
    expect(r.jumps).toBe(0);
  });

  it("一瞬だけ出て戻る状態は見せない", () => {
    const r = play(line([[1000, "F B L D2"], [1030, ""], [1400, "R"]]), 1800);
    expect(r.turns.map((x) => x.move)).toEqual(parseMoves("R"));
    expect(r.jumps).toBe(0);
  });

  // 950ms までは「1000ms に L' が終わる」と読み、その後は after と分かる
  const relearn = (after: [number, string][]) => {
    const [early, later] = [line([[1000, "L'"]]), line(after)];
    const a = new AheadTurns(solvedState());
    const seen: { move: number; k: number }[] = [];
    let [jumps, undos] = [0, 0];
    let last: Uint8Array = solvedState();
    for (let t = 0; t <= 1500; t += 16) {
      const s = a.step(t, t < 950 ? early : later);
      if (s.jump) jumps++;
      if (s.undo) undos++;
      if (s.turn) seen.push(s.turn);
      last = s.state;
    }
    return { seen, jumps, undos, last };
  };
  it("回している途中で違う手だと分かったら、戻してから正しい手を回す（飛ばない）", () => {
    const r = relearn([[1000, "R"]]);
    expect([r.jumps, r.undos]).toEqual([0, 1]);
    expect(statesEqual(r.last, st("R"))).toBe(true);
    const wrong = r.seen.filter((x) => x.move === parseMoves("L'")[0]).map((x) => x.k);
    expect(Math.max(...wrong)).toBeLessThan(0.7);
    expect(wrong[wrong.length - 1]).toBeLessThan(Math.max(...wrong));
  });
  it("手がなかったと分かったら、戻して元の状態のまま", () => {
    const r = relearn([]);
    expect([r.jumps, r.undos]).toEqual([0, 1]);
    expect(statesEqual(r.last, solvedState())).toBe(true);
  });
  it("手の時刻がずれただけ・後の手が増えただけなら、戻さない", () => {
    expect(relearn([[1060, "L'"]]).undos).toBe(0);
    const r = relearn([[1000, "L'"], [1050, "L' U"]]);
    expect([r.jumps, r.undos]).toEqual([0, 0]);
    expect(statesEqual(r.last, st("L' U"))).toBe(true);
  });

  it("つながらない状態には飛び、そこから続ける", () => {
    const r = play(line([[1000, "F B L D2 R"], [1500, "F B L D2 R U"]]), 1800);
    expect(r.jumps).toBe(1);
    expect(r.turns.map((x) => x.move)).toEqual(parseMoves("U"));
    expect(statesEqual(r.last, st("F B L D2 R U"))).toBe(true);
  });
});

// 向き o・傾き tilt（度。縦の軸のまわり）で、カメラの前と上の面が読めたとき。wrong: 向きを数え違えた読み（R を 90° 回して出す）
const read = (t: number, o: number, deg: number, state: Uint8Array) => {
  const a = (deg * Math.PI) / 180;
  const R = [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const ids = stickerIds(state);
  const marks = [18, 19, 20, 22, 24, 0, 4, 8].map((cell): [number, number] => [cell, ids[VIEW[o * 54 + cell]]]);
  return { t, R, marks, want: matToQuat(mul(R, ORIENTATIONS[o])) };
};
const deg = (a: Quaternion, b: Quaternion) => (a.angleTo(b) * 180) / Math.PI;

describe("PoseTape", () => {
  it("読めた ID から向きを決め、ゆっくり傾けた動きに遅れずに付いていく", () => {
    const tape = new PoseTape();
    const s = st("R U F");
    const all = Array.from({ length: 60 }, (_, i) => read(i * 16, 7, i * 0.8, s));
    for (const r of all) tape.push(r, stickerIds(s));
    expect(deg(tape.at(all[30].t)!, all[30].want)).toBeLessThan(1);
  });

  it("数枚だけ 90° 近く回って戻る読みは使わない", () => {
    const tape = new PoseTape();
    const s = st("R U F");
    const m = [Math.cos(1.3), -Math.sin(1.3), 0, Math.sin(1.3), Math.cos(1.3), 0, 0, 0, 1];
    for (let i = 0; i < 60; i++) {
      const r = read(i * 16, 7, 10, s);
      tape.push(i >= 28 && i < 33 ? { ...r, R: [...mul(m, r.R)] } : r, stickerIds(s));
    }
    expect(deg(tape.at(30 * 16)!, read(0, 7, 10, s).want)).toBeLessThan(2);
  });
});

describe("AheadShowing", () => {
  it("戻した手は、逆の手として記録に残す（記録をたどると、出していた状態になる）", () => {
    let moves = parseMoves("L'");
    const s = new AheadShowing(solvedState(), 300, 0, { push() {}, at: (t) => (t >= 1000 ? applyMoves(solvedState(), moves) : solvedState()) });
    for (let t = 1000; t <= 1600; t += 16) {
      if (t >= 1250) moves = parseMoves("R");
      s.frame(t, 16, new Quaternion());
    }
    expect(s.log.shown.flatMap((x) => x.moves ?? [])).toEqual(parseMoves("L' L R"));
  });

  it("遅れの分だけ後に、手と傾きを同じ時刻で出し、出したものを残す", () => {
    const s = new AheadShowing(solvedState(), 300, 0);
    const q = new Quaternion();
    let turnEnd = 0;
    let got: Quaternion | null = null;
    for (let t = 0; t <= 2000; t += 16) {
      s.pushPose(read(t, 7, 20, t < 1000 ? solvedState() : st("R")));
      if (t === 1008) s.push({ moves: [{ move: parseMoves("R")[0], t: 1000 }], base: null, view: null }, t);
      const f = s.frame(t, 16, q);
      if (f.turn) turnEnd = t;
      got = f.q;
    }
    expect(Math.abs(turnEnd - 1300)).toBeLessThan(24);
    expect(deg(got!, read(0, 7, 20, solvedState()).want)).toBeLessThan(1);
    expect(s.log.shown.map((x) => x.moves)).toEqual([undefined, parseMoves("R")]);
  });
});
