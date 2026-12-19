// Swift に移したマーカーの検出（native/detect）の符号の表が、JS（src/aruco/codes.ts）と同じか。検出の結果の照合は
// tests/debug/nativeDetect.debug.test.ts の画像で native/detect の swift test（CI の .github/workflows/detect.yml）
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { codesOf } from "../src/aruco/codes";

it("Swift の符号の表が unique54 と同じ", () => {
  const src = readFileSync(new URL("../native/detect/Sources/CubeDetect/Codes.swift", import.meta.url), "utf8");
  const body = src.match(/UNIQUE54_CODES: \[Int\] = \[([^\]]*)\]/)?.[1] ?? "";
  const codes = body.split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  expect(codes).toEqual(codesOf("unique54"));
});
