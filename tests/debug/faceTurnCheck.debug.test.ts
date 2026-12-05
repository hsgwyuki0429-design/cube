// 案 A（timing.ts の faceTurnTiming）を、realVideo の REAL_EDGE_FRAMES で書き出した端の前後のフレームに当て直す（認識をやり直さずに A の決まりを試す）。
//   FT_FILES=a.frames.json:start:F:6:t0:t,…（ファイル:端:手:姿勢:t0:t） npx vitest run -c vitest.debug.config.ts tests/debug/faceTurnCheck.debug.test.ts --silent=false
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { moveIndex } from "../../src/cube/model";
import { DEFAULT_TIMING, type LoggedFrame, faceTurnTiming } from "../../src/track/timing";
import { gridSpin } from "../../src/vision/pipeline";
import type { EdgeFrame } from "./lib/edges";

it("案 A を書き出したフレームに当てる", () => {
  for (const spec of (process.env.FT_FILES ?? "").split(",").filter(Boolean)) {
    const [file, side, mv, o, t0, t] = spec.split(":");
    const d = JSON.parse(readFileSync(file, "utf8")) as { frames: EdgeFrame[] };
    const frames: LoggedFrame[] = d.frames.map((f) => ({ t: f.t, faces: f.faces.map((x) => ({ slot: x.slot, labs: [], valid: [], masked: x.masked, ids: x.ids, shift: x.shift ?? undefined, ...(x.shift ? { spin: gridSpin(x.H) } : {}) })) }));
    const r = faceTurnTiming(frames, { move: moveIndex(mv), orient: Number(o), t0: Number(t0), t: Number(t) }, { ...DEFAULT_TIMING, faceTurn: true });
    console.log(`${file.split("/").pop()} ${side} ${mv}: ${JSON.stringify(r)}`);
  }
});
