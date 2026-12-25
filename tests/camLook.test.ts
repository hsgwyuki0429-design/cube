// カメラの撮り方の比べ: 順番（どの撮り方も同じ数・同じだけ早い番と遅い番）・結果を足す・終わったら自動に戻る
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROUNDS, TRIAL_LOOKS, TRIAL_SOLVES, type TrialRow, addTrialRow, camLook, camLookNow, camTrial, readScore, setChosenLook, setTrialOn, trialLook, trialTable } from "../src/app/camLook";
import { encodeLat } from "../src/track/shape/latticeWire";

const row = (look: TrialRow["look"], markers = 10): TrialRow => ({ look, at: 0, markers, few: 0, off: 0, torch: camLook(look).torch });

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
});

describe("撮り方の比べ", () => {
  it("シャッターとライトを組み合わせる。知らない名前（前の版の torch など）は自動", () => {
    expect(camLook("s1000+high")).toEqual({ maxShutter: 1 / 1000, bias: 0, torch: 1 });
    expect(camLook("dim")).toEqual({ maxShutter: 0, bias: -1, torch: 0 });
    setChosenLook("s500+low");
    expect(camLookNow()).toBe("s500+low");
    for (const old of ["torch", "s500+off+", "toString"]) {
      localStorage.setItem("cv-camlook", old);
      expect(camLookNow()).toBe("auto");
    }
  });

  it("どの撮り方も同じ数で、番も偏らない", () => {
    const at = new Map(TRIAL_LOOKS.map((n) => [n, [] as number[]]));
    for (let i = 0; i < TRIAL_SOLVES; i++) at.get(trialLook(i)!)!.push(i % TRIAL_LOOKS.length);
    for (const v of at.values()) expect([...v].sort()).toEqual(Array.from({ length: ROUNDS }, (_, i) => i));
    expect(trialLook(TRIAL_SOLVES)).toBeNull();
  });

  it("始めなければ選んだ撮り方・途中は順番どおり・終わったら選んだ撮り方に戻る", () => {
    expect(camLookNow()).toBe("auto");
    expect(addTrialRow(row("auto"))).toBe(false);
    expect(camTrial().rows).toHaveLength(0);
    setChosenLook("dim");
    setTrialOn(true);
    for (let i = 0; i < TRIAL_SOLVES; i++) {
      expect(camLookNow()).toBe(trialLook(i));
      // 違う撮り方のソルブ（始める前に撮り終えたもの）は数えない
      addTrialRow(row(TRIAL_LOOKS.find((n) => n !== trialLook(i))!));
      expect(camTrial().rows).toHaveLength(i);
      expect(addTrialRow(row(trialLook(i)!))).toBe(i === TRIAL_SOLVES - 1);
    }
    expect(camTrial().on).toBe(false);
    expect(camLookNow()).toBe("dim");
    setTrialOn(true); // もう一度: 最初から
    expect(camTrial().rows).toHaveLength(0);
  });

  it("平均。ライトが点かなかったソルブは入れない", () => {
    const t = trialTable([row("auto", 10), row("auto", 12), { ...row("s1000+mid", 4), torch: 0 }]);
    expect(t).toEqual([{ look: "auto", n: 2, markers: 11, few: 0, off: 0 }]);
  });

  it("読みの数え方は計測の間だけ", () => {
    const cam = { f: 900, cx: 360, cy: 640 };
    const m = (id: number) => ({ id, side: 20, corners: [0, 0, 1, 0, 1, 1, 0, 1] });
    const out = { t: 0, status: "lost" as const, pose: null, turn: null, turnStart: 0, inliers: 3, outliers: 1, quadHits: 0, freeHits: 0, sight: null };
    const frames = [0, 4, 8].map((t, i) => ({ t, cam, markers: Array.from({ length: [2, 6, 50][i] }, (_, k) => m(k)), quads: [] }));
    expect(readScore([encodeLat(frames, frames.map(() => out))], 100, 100, 105)).toEqual({ markers: 4, few: 50, off: 25 });
    expect(readScore([], 0, 0, 1)).toBeNull();
  });
});
