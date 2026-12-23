import { describe, expect, it } from "vitest";
import { lensFocalOf, nativeCameraNote, requestedFacing } from "../src/app/cameraPick";

const list = [
  { id: "f", label: "Front Camera" },
  { id: "b", label: "Back Camera" },
  { id: "j", label: "背面超広角カメラ" },
  { id: "x", label: "カメラ 4" },
];
const s = (cameraId: string, cameraFacing: { id: string; facing: "user" | "environment" } | null = null) => ({ cameraId, cameraFacing, facingMode: "user" as const });

describe("これから開くカメラの向き", () => {
  it("カメラを選んでいなければ、頼んだ向き", () => {
    expect(requestedFacing(s(""), [])).toBe("user");
    expect(requestedFacing({ ...s(""), facingMode: "environment" }, [])).toBe("environment");
  });
  it("一覧の名前から", () => {
    expect(requestedFacing(s("b"), list)).toBe("environment");
    expect(requestedFacing(s("j"), list)).toBe("environment");
    expect(requestedFacing(s("f"), list)).toBe("user");
  });
  it("起動直後（一覧が空）・名前のないカメラは「分からない」。背面ではないとみなさない", () => {
    expect(requestedFacing(s("b"), [])).toBeNull();
    expect(requestedFacing(s("x"), list)).toBeNull();
  });
  it("前に開いたときの向きを覚えていれば、一覧が空でも分かる。別のカメラのものは使わない", () => {
    expect(requestedFacing(s("b", { id: "b", facing: "environment" }), [])).toBe("environment");
    expect(requestedFacing(s("b", { id: "f", facing: "user" }), [])).toBeNull();
  });
});

describe("240fps で撮れていない知らせ", () => {
  const x = { app: true, facing: "environment" as const, running: false, wanted: true, readOn: true };
  it("ネイティブ版の背面カメラで、ネイティブのカメラが動いていないときだけ", () => {
    expect(nativeCameraNote(x)).toContain("60fps");
    expect(nativeCameraNote({ ...x, running: true })).toBeNull();
    expect(nativeCameraNote({ ...x, app: false })).toBeNull();
    expect(nativeCameraNote({ ...x, facing: "user" })).toBeNull();
  });
  it("自分でオフにしたときは、Swift で読む設定がオンのときだけ", () => {
    expect(nativeCameraNote({ ...x, wanted: false })).toContain("オフ");
    expect(nativeCameraNote({ ...x, wanted: false, readOn: false })).toBeNull();
  });
});

describe("レンズの焦点距離", () => {
  it("1 倍・分からないカメラは渡さない（今までの仮定のまま）。0.5・2 倍は画角から", () => {
    expect(lensFocalOf(null)).toBeUndefined();
    expect(lensFocalOf({ label: "Back Camera" })).toBeUndefined();
    expect(lensFocalOf({ lens: { zoom: 1, fov: 70.65 } })).toBeUndefined();
    expect(lensFocalOf({ lens: { zoom: 0.5, fov: 106 } })).toBeCloseTo(0.377, 2);
    expect(lensFocalOf({ lens: { zoom: 2, fov: 39 } })).toBeCloseTo(1.41, 2);
    expect(lensFocalOf({ label: "背面超広角カメラ" })).toBe(0.4);
  });
});
