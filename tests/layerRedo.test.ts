import { describe, expect, it } from "vitest";
import { SLOTS } from "../src/track/shape/lattice";
import { DEFAULT_REDO, redoLayerTurns } from "../src/track/shape/layerRedo";
import type { LatticeFrame } from "../src/track/shape/latticeMotion";

const rotX = (a: number) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const rotY = (a: number) => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const mul = (a: number[], b: number[]) => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
// 格子の y = layer の層のマスだけに読み（と、ほかの層に extra 枚）
function sightOn(layer: number, extra = 0): Int16Array {
  const s = new Int16Array(54).fill(-1);
  let n = 0;
  SLOTS.forEach((sl, k) => {
    if (sl.pos[1] === layer) s[k] = k;
    else if (n < extra) {
      s[k] = k;
      n++;
    }
  });
  return s;
}
// 止まっている → 体が y 軸のまわりに total 回る（steps フレーム、dt ms ごと） → 止まっている
function frames(total: number, steps: number, dt: number, sight: () => Int16Array): LatticeFrame[] {
  const R0 = rotX(0.5);
  const out: LatticeFrame[] = [];
  let t = 0;
  for (let k = 0; k < 5; k++) out.push({ t: (t += dt), R: R0, turn: null, sight: sight() });
  for (let k = 1; k <= steps; k++) out.push({ t: (t += dt), R: mul(R0, rotY((total * k) / steps)), turn: null, sight: sight() });
  const R1 = mul(R0, rotY(total));
  for (let k = 0; k < 5; k++) out.push({ t: (t += dt), R: R1, turn: null, sight: sight() });
  return out;
}

describe("案B: 見えている層だけ速く回ったら層を回したとする", () => {
  it("見えているのが 1 つの層だけで 90° を速く回った: 体は止めて、その層を回す", () => {
    const f = frames(Math.PI / 2, 12, 4.17, () => sightOn(1));
    const r = redoLayerTurns(f);
    expect(r.segments).toHaveLength(1);
    const g = r.segments[0];
    expect(g.axis).toBe(1);
    expect(g.layer).toBe(1);
    expect(g.deg).toBeCloseTo(90, 0);
    for (let k = g.from + 1; k <= g.to; k++) {
      expect(r.frames[k].R).toEqual(f[g.from].R);
      expect(r.frames[k].sight.every((x) => x < 0)).toBe(true);
    }
    expect(r.frames[g.to].turn!.angle).toBeCloseTo(Math.PI / 2, 5);
    // 元のフレームは変えない
    expect(f[g.to].turn).toBeNull();
  });
  it("ほかの層のマーカーも 2 枚以上見えていれば、キューブ全体が回ったまま", () => {
    expect(redoLayerTurns(frames(Math.PI / 2, 12, 4.17, () => sightOn(1, 2))).segments).toHaveLength(0);
  });
  it("ゆっくり（250ms より長く）回ったのは持ち替えとして決め直さない", () => {
    expect(redoLayerTurns(frames(Math.PI / 2, 80, 4.17, () => sightOn(1))).segments).toHaveLength(0);
  });
  it("90° の倍数で止まらなければ決め直さない", () => {
    expect(redoLayerTurns(frames((50 * Math.PI) / 180, 12, 4.17, () => sightOn(1))).segments).toHaveLength(0);
  });
  it("当てはめが途中で別の層を回したと見たフレームがあっても、turnFrames なら見えている層の回転として決め直す", () => {
    const f = frames(Math.PI / 2, 12, 4.17, () => sightOn(1));
    // 回っている途中の 3 フレームは、見えていない層（x 軸の -1）が回っていると見た（体の向きはそのまま）
    for (const k of [8, 9, 10]) f[k] = { ...f[k], turn: { axis: 0, layer: -1, angle: 0.3 } };
    expect(redoLayerTurns(f).segments).toHaveLength(0);
    const r = redoLayerTurns(f, { ...DEFAULT_REDO, turnFrames: true });
    expect(r.segments).toHaveLength(1);
    expect(r.segments[0].axis).toBe(1);
    expect(r.frames[r.segments[0].to].turn!.angle).toBeCloseTo(Math.PI / 2, 5);
  });
  it("turnFrames: 見えている層そのものが回っていると見たフレームは、体 · 層の回転を見えている向きにする", () => {
    const f = frames(Math.PI / 2, 12, 4.17, () => sightOn(1));
    // 途中の 3 フレームは体を回し始めの前に戻し、見えている層（y 軸の 1）が同じだけ回ったと見た
    const R0 = f[4].R;
    for (const k of [8, 9, 10]) f[k] = { ...f[k], R: R0, turn: { axis: 1, layer: 1, angle: (Math.PI / 2) * ((k - 4) / 12) } };
    const r = redoLayerTurns(f, { ...DEFAULT_REDO, turnFrames: true });
    expect(r.segments).toHaveLength(1);
    expect(r.segments[0].deg).toBeCloseTo(90, 0);
    for (let k = r.segments[0].from + 1; k <= r.segments[0].to; k++) expect(r.frames[k].turn!.angle).toBeCloseTo((Math.PI / 2) * Math.min(1, (k - 4) / 12), 5);
  });
});
