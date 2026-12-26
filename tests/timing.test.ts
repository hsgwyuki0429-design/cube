// 手の時刻（src/track/timing.ts）: ArUco のフレーム（マーカーの本体の格子からのずれ shift がある）では、色ではなくマーカーの位置で
// 層の動きを見る。色（代表色）は層が回っても変わらないフレームで、回し始め・回し終わりをマーカーから決める
import { describe, expect, it } from "vitest";
import { ARUCO_REFS } from "../src/aruco/palette";
import { DEFAULT_TIMING, type LoggedFrame, cellInLayer, edgeTiming, faceTurnTiming, moveTiming } from "../src/track/timing";
import type { Lab } from "../src/vision/color";

const R = 3; // R（時計回り）
const DT = 1000 / 30;

// 正面（slot 2）と上（slot 0）の 2 面。層 R の側面のマスは、moving(t) のとき読めず（ぶれ）、after(t) のとき回した後のステッカー
function frames(moving: (t: number) => boolean, after: (t: number) => boolean, jitter = 0): LoggedFrame[] {
  const out: LoggedFrame[] = [];
  for (let i = 0; i <= 15; i++) {
    const t = i * DT;
    out.push({
      t,
      faces: [0, 2].map((slot) => {
        const layer = Array.from({ length: 9 }, (_, cell) => cellInLayer(0, slot, cell, 1));
        const lost = (cell: number) => layer[cell] && moving(t);
        return {
          slot,
          // 色は揃った面の代表色のまま（色で補った・ID なし追跡で引き継いだマスは、回している途中も前の色）
          labs: Array.from({ length: 9 }, () => [...ARUCO_REFS[slot === 0 ? 0 : 2]] as Lab),
          valid: new Array(9).fill(true),
          spread: new Array(9).fill(0),
          masked: new Array(9).fill(false),
          shift: Array.from({ length: 9 }, (_, cell) => (lost(cell) ? null : ([jitter * Math.sin(i * 7 + cell), jitter * Math.cos(i * 5 + cell)] as [number, number]))),
          ids: Array.from({ length: 9 }, (_, cell) => (lost(cell) ? -1 : (slot === 0 ? 0 : 18) + cell + (layer[cell] && after(t) ? 100 : 0))),
        };
      }),
    });
  }
  return out;
}

describe("手の時刻（マーカーの位置）", () => {
  // 回転: 200〜330ms（7・8・9 枚目で層が読めない）、後ろは回した後のステッカー
  const fr = frames(
    (t) => t > 210 && t < 320,
    (t) => t > 320,
  );

  it("色が変わらなくても、層のマーカーが読めなくなったフレームを回し始めにする", () => {
    const tm = moveTiming(fr, { move: R, t0: 200, t: 367, orient: 0 }, { ...DEFAULT_TIMING, refs: ARUCO_REFS });
    expect(tm.exact).toBe(true);
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
    expect(tm.endExact).toBe(true);
    expect(tm.end).toBeCloseTo((9 * DT + 10 * DT) / 2, 0);
  });

  it("t0 が回し終わりより後でも、回した後の静止を回し始めの前と取り違えない", () => {
    const tm = moveTiming(fr, { move: R, t0: 400, t: 433, orient: 0 }, { ...DEFAULT_TIMING, refs: ARUCO_REFS });
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
  });

  it("止まっている間のマーカーの位置の揺れは動きとみなさない", () => {
    const noisy = frames(
      (t) => t > 210 && t < 320,
      (t) => t > 320,
      0.06,
    );
    const tm = moveTiming(noisy, { move: R, t0: 200, t: 367, orient: 0 }, { ...DEFAULT_TIMING, refs: ARUCO_REFS });
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
  });

  it("止まって見えた後、1 手より長く層が読めなければ、隠れただけなので回し始めを決めない", () => {
    const hidden = frames(
      (t) => t > 110 && t < 390,
      (t) => t > 390,
    );
    expect(moveTiming(hidden, { move: R, t0: 367, t: 400, orient: 0 }, { ...DEFAULT_TIMING, refs: ARUCO_REFS })).toMatchObject({ start: 367, exact: false, moved: false });
  });

  it("層がずっと見えなければ、時刻をフレームから決められない（exact でない）", () => {
    const hidden = fr.map((f) => ({ ...f, faces: f.faces.map((x) => ({ ...x, masked: (x.masked ?? []).map((_, cell) => cellInLayer(0, x.slot, cell, 1)) })) }));
    const tm = moveTiming(hidden, { move: R, t0: 200, t: 367, orient: 0 }, { ...DEFAULT_TIMING, refs: ARUCO_REFS });
    expect(tm.exact).toBe(false);
    expect(tm.endExact).toBe(false);
  });

  it("端の手が inferred（どの手か決まらない）でも、層の動いた時刻が決まればタイムの端は確か", () => {
    const opts = { ...DEFAULT_TIMING, refs: ARUCO_REFS };
    const timing = (m: Parameters<typeof moveTiming>[1]) => moveTiming(fr, m, opts);
    const m = { move: R, t0: 200, t: 367, orient: 0, inferred: true };
    // これまで: inferred の手は時刻を見ない（観測の時刻のまま・exact でない）
    expect(moveTiming(fr, m, opts).exact).toBe(false);
    const start = edgeTiming(m, "start", timing);
    const end = edgeTiming(m, "end", timing);
    expect(start.sure).toBe(true);
    expect(end.sure).toBe(true);
    expect(start.tm!.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
    expect(end.tm!.end).toBeCloseTo((9 * DT + 10 * DT) / 2, 0);
    // 層が見えなければ確かにならない
    const hidden = fr.map((f) => ({ ...f, faces: f.faces.map((x) => ({ ...x, masked: (x.masked ?? []).map((_, cell) => cellInLayer(0, x.slot, cell, 1)) })) }));
    expect(edgeTiming(m, "start", (x) => moveTiming(hidden, x, opts)).sure).toBe(false);
    expect(edgeTiming(m, "end", (x) => moveTiming(hidden, x, opts)).sure).toBe(false);
    // 別の面の手（L: 層は動いていない）と取り違えていれば、動き出しが見つからないので確かにならない
    expect(edgeTiming({ ...m, move: 12 }, "start", timing).sure).toBe(false);
  });
});

// 案 A（TimingOptions.faceTurn）: カメラを向いた面（正面のスロット）を回す手。層の側面は写らず、回す面そのもののマーカーが止まって読めた
// フレームと、動いている（ぶれて面が組めない・格子の向きが変わった）フレームの境で端を決める
describe("カメラを向いた面を回す手の時刻（faceTurn）", () => {
  const F = 6; // F（時計回り）: 姿勢 0 で F は正面
  // 正面だけ。moving(i) = 面が組めない（ぶれ）、spin(i) = 格子の向き、after(i) = 回した後の並び、masked(i) = 指（マーカーが読めない）
  const faceOnly = (o: { moving?: (i: number) => boolean; spin?: (i: number) => number; after: (i: number) => boolean; masked?: (i: number) => boolean }): LoggedFrame[] =>
    Array.from({ length: 16 }, (_, i) => ({
      t: i * DT,
      faces: o.moving?.(i)
        ? []
        : [
            {
              slot: 2,
              labs: Array.from({ length: 9 }, () => [...ARUCO_REFS[2]] as Lab),
              valid: new Array(9).fill(true),
              spread: new Array(9).fill(0),
              masked: Array.from({ length: 9 }, (_, c) => !!o.masked?.(i) && c !== 4),
              shift: Array.from({ length: 9 }, (_, c) => (o.masked?.(i) && c !== 4 ? null : ([0, 0] as [number, number]))),
              ids: Array.from({ length: 9 }, (_, c) => (o.masked?.(i) && c !== 4 ? -1 : c === 4 ? 22 : 18 + c + (o.after(i) ? 100 : 0))),
              spin: o.spin?.(i) ?? (o.after(i) ? -5 : 2),
            },
          ],
    }));
  const opts = { ...DEFAULT_TIMING, refs: ARUCO_REFS };
  const m = { move: F, t0: 6 * DT, t: 10 * DT, orient: 0 };

  it("面が組めないフレーム（ぶれ）の前後で、回し始め・回し終わりが決まる。設定がなければ決まらない", () => {
    const fr = faceOnly({ moving: (i) => i >= 7 && i <= 9, after: (i) => i >= 10 });
    expect(moveTiming(fr, m, opts).endExact).toBe(false);
    const tm = moveTiming(fr, m, { ...opts, faceTurn: true });
    expect(tm.exact && tm.moved && tm.endExact).toBe(true);
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
    expect(tm.end).toBeCloseTo((9 * DT + 10 * DT) / 2, 0);
  });

  it("読めたまま格子の向きが大きく変われば動いている", () => {
    const spin = (i: number) => (i <= 6 ? 2 : i >= 10 ? -5 : 2 + 20 * (i - 6));
    const tm = moveTiming(faceOnly({ spin, after: (i) => i >= 8 }), m, { ...opts, faceTurn: true });
    expect(tm.endExact).toBe(true);
    expect(tm.end).toBeCloseTo((9 * DT + 10 * DT) / 2, 0);
  });

  it("回り始めはゆっくり（1 フレーム数度）: はっきり動いたフレームから、同じ向きに回っている所まで遡る", () => {
    // 6 枚目まで止まっている（キューブ全体がゆっくり傾く 0.3°/フレーム）、7〜9 枚目で 3・4・5° ずつ（30fps）、10〜11 枚目はぶれ
    const spin = (i: number) => (i <= 6 ? 0.3 * i : i <= 9 ? 1.8 + [3, 7, 12][i - 7] : 7);
    const tm = moveTiming(faceOnly({ spin, moving: (i) => i === 10 || i === 11, after: (i) => i >= 12 }), { ...m, t: 12 * DT }, { ...opts, faceTurn: true });
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
    expect(tm.end).toBeCloseTo((11 * DT + 12 * DT) / 2, 0);
  });

  it("回す前にキューブ全体が傾いて止まった動きは回し始めにしない（回した後の並びにつながる動きから遡る）", () => {
    // 2〜3 枚目で全体が 20° 傾いて止まる（並びは回す前のまま。30fps で 1 フレーム 10°）、7〜9 枚目がぶれ、10 枚目から回した後の並び
    const spin = (i: number) => (i < 2 ? 0 : i === 2 ? -10 : i < 10 ? -20 : -25);
    const tm = moveTiming(faceOnly({ spin, moving: (i) => i >= 7 && i <= 9, after: (i) => i >= 10 }), { ...m, t0: 2 * DT }, { ...opts, faceTurn: true });
    expect(tm.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
  });

  it("動いて見える間が 1 手より長ければ決めない（画質が低くて止まった面も読めないとき）", () => {
    // 3〜10 枚目（8 枚 = 267ms）ずっと面が組めない: 90° の手の上限 200ms より長い
    const tm = moveTiming(faceOnly({ moving: (i) => i >= 3 && i <= 10, after: (i) => i >= 11 }), { ...m, t0: 3 * DT, t: 11 * DT }, { ...opts, faceTurn: true });
    expect(tm.moved).toBe(false);
    expect(tm.endExact).toBe(false);
    // 同じ長さでも 180° の手なら（上限 320ms）決まる
    const half = moveTiming(faceOnly({ moving: (i) => i >= 3 && i <= 10, after: (i) => i >= 11 }), { ...m, move: F + 1, t0: 3 * DT, t: 11 * DT }, { ...opts, faceTurn: true });
    expect(half.moved && half.endExact).toBe(true);
  });

  it("A2: 側面のマスがキューブ全体の揺れで早く動いても、回す面が止まって回す前の並びで読めた後の動き出しを使う", () => {
    // 上の面（スロット 0）の手前の行（F の層の側面）が 3〜4 枚目で揺れて 5〜6 枚目は写らない。正面は 6 枚目まで回す前の並びで止まり、7〜9 枚目がぶれ
    const fr = faceOnly({ moving: (i) => i >= 7 && i <= 9, after: (i) => i >= 10 });
    for (const [i, f] of fr.entries()) {
      if (i >= 5 && i <= 9) continue;
      const shake = i === 3 || i === 4;
      f.faces.push({
        slot: 0,
        labs: Array.from({ length: 9 }, () => [...ARUCO_REFS[0]] as Lab),
        valid: new Array(9).fill(true),
        spread: new Array(9).fill(0),
        masked: new Array(9).fill(false),
        shift: Array.from({ length: 9 }, (_, c) => (shake && c >= 6 ? [0.3 * (i - 2), 0.3] : [0, 0]) as [number, number]),
        ids: Array.from({ length: 9 }, (_, c) => c + (c >= 6 && i >= 10 ? 100 : 0)),
      });
    }
    const side = moveTiming(fr, m, { ...opts, faceTurn: true });
    expect(side.moved && side.start < 4 * DT).toBe(true);
    const later = moveTiming(fr, m, { ...opts, faceTurn: true, faceTurnLater: true });
    expect(later.start).toBeCloseTo((6 * DT + 7 * DT) / 2, 0);
  });

  it("指で隠れたフレームでは決めない", () => {
    const tm = moveTiming(faceOnly({ masked: (i) => i >= 7 && i <= 9, after: (i) => i >= 10 }), m, { ...opts, faceTurn: true });
    expect(tm.endExact).toBe(false);
    expect(tm.moved).toBe(false);
  });

  it("回す面が正面にない姿勢では使わない", () => {
    const fr = faceOnly({ moving: (i) => i >= 7 && i <= 9, after: (i) => i >= 10 });
    expect(faceTurnTiming(fr, { ...m, move: 0 }, { ...opts, faceTurn: true })).toEqual({ start: null, end: null });
  });
});
