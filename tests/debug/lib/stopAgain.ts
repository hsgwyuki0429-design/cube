// 書き出しに入った Swift の読みから、タイマーの停止の判定（src/app/stopDetect.ts の、追跡に頼らない ID の経路）を今の版で通し直す。
// ライブの Worker と同じ間引き（15ms・回っていないフレーム）で見る
import { StopDetector } from "../../../src/app/stopDetect";
import type { LatFrame } from "../../../src/track/shape/latticeWire";
import { NativeLive } from "../../../src/track/shape/nativeLive";
import { sightFrame } from "../../../src/track/sight";
import { slotsPlausible } from "../../../src/track/slotCheck";
import { orderedSlotJump } from "../../../src/vision/arucoFrame";

export function stopAgain(lat: readonly LatFrame[], from: number, opts: ConstructorParameters<typeof StopDetector>[0] = {}): { at: number; until: number } | null {
  const native = new NativeLive(15, false, true);
  const order = {};
  const d = new StopDetector(opts);
  for (const fr of lat) {
    if (fr.t < from) continue;
    for (const g of native.read([fr], false)) {
      if (!g.result.faces.length || orderedSlotJump(order, g.result.faces, g.t)) continue;
      const s = sightFrame(g.t, g.result);
      if (!slotsPlausible(s)) continue;
      const at = d.frame(g.t, s);
      if (at !== null) return { at, until: g.t };
    }
  }
  return null;
}
