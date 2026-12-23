import { describe, expect, it, vi } from "vitest";

vi.mock("../src/app/controller", () => ({ controller: {}, PREVIEW_DELAY_MS: 90 }));
import { coverRect } from "../src/ui/nativeView";

describe("iPhone が直接映す映像の置き場所", () => {
  it("枠いっぱいに切り抜き、はみ出す分を両側に同じだけ", () => {
    // 縦持ちの映像を横長の枠に: 横幅を合わせ、上下がはみ出す
    expect(coverRect(360, 300, 720, 1280)).toEqual({ left: 0, top: -170, width: 360, height: 640 });
    // 横持ちの映像を縦長の枠に: 高さを合わせ、左右がはみ出す
    expect(coverRect(360, 360, 1280, 720)).toEqual({ left: -140, top: 0, width: 640, height: 360 });
  });
});
