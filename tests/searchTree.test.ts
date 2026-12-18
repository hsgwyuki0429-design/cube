import { describe, expect, it } from "vitest";
import { TreeSide } from "../src/ui/searchTree";
import type { DirShow } from "../src/vision/showProtocol";

const dir = (tree: number[]): DirShow => ({ t: 0, hyps: 2, near: 2, dropped: 0, steps: 1, seen: 2, tree });

describe("探索の木（止めた後の画面）", () => {
  it("一番よい道・ほかの仮説の節が親でも置ける・消えた枝は落とした枝", () => {
    const s = new TreeSide([0, 0], [1, 0]);
    // 一番よい仮説: 3 → 2 → 1（葉から根へ）。2 本目: 4 → 2（2 は 1 本目の節）
    s.update(dir([3, 2, 5, 1, 2, 1, 6, 1, 1, -1, 7, 1, 4, 2, 8, 0]), 0);
    expect(s.bestPath.map((n) => n.id)).toEqual([1, 2, 3]);
    expect(s.bestLeaf?.id).toBe(3);
    const n2 = s.nodes.get(2)!;
    const n4 = s.nodes.get(4)!;
    // 4 は 2 の先に置かれる（親の場所から 1 手ぶん先）
    expect(n4.x).toBeCloseTo(n2.x + 1);
    // 次の知らせで 4 が消えた: 落とした枝として残り、時間がたつと消える
    s.update(dir([3, 2, 5, 1, 2, 1, 6, 1, 1, -1, 7, 1]), 100);
    expect(s.nodes.get(4)?.alive).toBe(false);
    s.update(dir([3, 2, 5, 1, 2, 1, 6, 1, 1, -1, 7, 1]), 5000);
    expect(s.nodes.has(4)).toBe(false);
    // 置いた節は動かない
    expect(s.nodes.get(2)!.x).toBe(n2.x);
  });
});
