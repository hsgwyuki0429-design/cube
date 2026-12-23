import { describe, expect, it } from "vitest";
import { ACCENTS, BASES, baseColors, contrast, pickBase } from "../src/ui/accent";

const light = BASES.filter((b) => !b[3]);
const dark = BASES.filter((b) => b[3]);

describe("画面の色（背景・文字と線・アクセント）", () => {
  it("はじめは白い地に黒", () => {
    expect(baseColors({ paper: "white", ink: "black" }, "yellow")).toEqual({ paper: "#ffffff", ink: "#000000", onAccent: "#000000", dark: false });
  });

  it("明るい色と暗い色なら、どの組み合わせも文字が読める。アクセントの上の文字も", () => {
    for (const l of light)
      for (const d of dark) {
        expect(contrast(l[2], d[2])).toBeGreaterThan(7);
        for (const [id, , color] of ACCENTS)
          for (const pick of [
            { paper: l[0], ink: d[0] },
            { paper: d[0], ink: l[0] },
          ])
            expect(contrast(baseColors(pick, id).onAccent, color)).toBeGreaterThanOrEqual(4.5);
      }
  });

  it("どの順に選んでも、背景と文字が両方明るい・両方暗いにはならない", () => {
    const tone = (id: string) => BASES.find((b) => b[0] === id)![3];
    for (const paper of BASES)
      for (const ink of BASES.filter((b) => b[3] !== paper[3]))
        for (const key of ["paper", "ink"] as const)
          for (const [id] of BASES) {
            const got = pickBase({ paper: paper[0], ink: ink[0] }, key, id);
            expect(got[key]).toBe(id);
            expect(tone(got.paper)).not.toBe(tone(got.ink));
          }
    expect(pickBase({ paper: "white", ink: "black" }, "paper", "navy")).toEqual({ paper: "navy", ink: "white" });
    expect(pickBase({ paper: "white", ink: "black" }, "paper", "cream")).toEqual({ paper: "cream", ink: "black" });
  });

  it("保存された値が読めない組み合わせなら、白と黒に戻す", () => {
    expect(baseColors({ paper: "navy", ink: "black" }, "yellow")).toMatchObject({ paper: "#ffffff", ink: "#000000" });
    expect(baseColors({ paper: "?", ink: "black" }, "yellow")).toMatchObject({ paper: "#ffffff", ink: "#000000" });
  });
});
