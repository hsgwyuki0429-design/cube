import { describe, expect, it } from "vitest";
import { bestDownOf, targetDown } from "../src/app/angleTarget";
import { downOf } from "../src/app/phoneTilt";

const of = (...xs: (number | undefined)[]) => targetDown(xs.map((bestDown) => ({ bestDown })));

describe("スマホの角度の目標", () => {
  it("はじめは 45°。1 本では飛ばず、同じ回し方が続くとその人の角度になる", () => {
    expect(of()).toBe(45);
    expect(of(undefined, undefined)).toBe(45);
    expect(of(60)).toBe(45);
    expect(of(60, 60, 60)).toBe(60);
    // 新しい 5 本だけ・1 本の外れでは動かない
    expect(of(60, 60, 20, 60, 60, 10, 10, 10)).toBe(60);
    // 実機の 7 本（新しい順）
    expect(of(44, 45, 47, 42, 45, 43, 51)).toBe(45);
  });

  it("動かす分だけを、ソルブ中の傾きに足す", () => {
    expect(bestDownOf(50, { now: 59, best: 49 })).toBe(40);
    expect(bestDownOf(78, { now: 20, best: 45 })).toBe(80);
  });

  it("カメラが見下ろす角度: 平らに置くと真下・立てると水平", () => {
    expect(downOf(1, "environment")).toBeCloseTo(90);
    expect(downOf(0, "environment")).toBeCloseTo(0);
    expect(downOf(Math.SQRT1_2, "environment")).toBeCloseTo(45);
    expect(downOf(-1, "user")).toBeCloseTo(90);
  });
});
