// Swift に移したマーカーの検出（native/detect）の符号の表が、JS（src/aruco/codes.ts）と同じか。検出の結果の照合は
// tests/debug/nativeDetect.debug.test.ts の画像で native/detect の swift test（CI の .github/workflows/detect.yml）
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BARE_CORNER_CODES, codesOf } from "../src/aruco/codes";

const swift = (name: string): number[] => {
  const src = readFileSync(new URL("../native/detect/Sources/CubeDetect/Codes.swift", import.meta.url), "utf8");
  const body = src.match(new RegExp(`${name}: \\[Int\\] = \\[([^\\]]*)\\]`))?.[1] ?? "";
  return body.split(",").map((s) => s.trim()).filter(Boolean).map(Number);
};

it("Swift の符号の表が unique54 と、枠なしの角の符号と同じ", () => {
  expect(swift("UNIQUE54_CODES")).toEqual(codesOf("unique54"));
  expect(swift("BARE_CORNER_CODES")).toEqual(BARE_CORNER_CODES);
});
