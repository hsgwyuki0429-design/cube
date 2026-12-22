import { describe, expect, it } from "vitest";
import { f2lLook, f2lPlan, slotsFor } from "../src/cube/f2l";
import { applyMoves, parseMoves, solvedState } from "../src/cube/model";
import { stagesOf } from "../src/cube/stages";

// 解き終わりから逆にたどって、手順だけで始まりの状態を作る
const startOf = (alg: string) => applyMoves(solvedState(), parseMoves(alg).reverse().map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2))));
const D = 3;
const SUNE = "R U R' U R U2 R'";
const T = "R U R' U' R' F R2 U' R' U' R U R' F'";
const LL = ` ${SUNE} ${T}`; // 上の面が残っていないと、どの面のクロスで解いたか決まらない
const len = (a: string) => parseMoves(a).length;

describe("F2L のスロット", () => {
  it("クロスの面ごとに 4 つ", () => {
    for (let c = 0; c < 6; c++) expect(slotsFor(c)).toHaveLength(4);
  });

  it("いま入れているペアと、入る手", () => {
    const alg = "R U R'" + LL; // F2L は FR のスロットだけ崩れた状態から
    const plan = f2lPlan(stagesOf(startOf(alg), parseMoves(alg)), len(alg));
    expect(plan).toHaveLength(len(alg) + 1);
    expect(plan[0]?.slot).toEqual([1, 2]); // R と F
    expect(plan[0]?.doneAt).toBe(3);
    expect(plan[0]?.solved).toHaveLength(3);
    expect(plan[3]).toBeNull(); // F2L が済んだ後
    expect(f2lPlan(null, 3)).toEqual([null, null, null, null]);
  });

  it("目立たせるのは、いま入れているペアだけ。クロスと入れたペアは solved、ほかは rest", () => {
    const alg = "R U R'" + LL;
    const look = f2lLook(D, f2lPlan(stagesOf(startOf(alg), parseMoves(alg)), len(alg))[0])!;
    expect(look([1, 2])).toBe("pair");
    expect(look([2, 3, 1])).toBe("pair"); // 色の順によらない
    expect(look([3, 4])).toBe("solved"); // クロス
    expect(look([4, 5])).toBe("solved");
    expect(look([0])).toBe("solved"); // センター
    expect(look([0, 2])).toBe("rest");
    expect(f2lLook(D, null)).toBeNull();
  });
});

describe("段階の区切り", () => {
  // クロスと F2L のペア 2 つ（FL・FR の順）を入れてから Sune・T-perm
  const F2L = "L' U L U R U' R' U R U R'"; // FL に入れてから FR

  it("F2L・OLL・PLL の終わり", () => {
    const alg = `${F2L} ${SUNE} ${T}`;
    const s = stagesOf(startOf(alg), parseMoves(alg))!;
    expect(s.face).toBe(D);
    expect([s.pairs[3], s.oll, s.pll]).toEqual([len(F2L), len(F2L) + 7, len(F2L) + 21]);
    expect(s.guessed).toBe(false);
  });

  it("OLL の最後の手と PLL の最初の手がまとまっていても、PLL は OLL に入らない", () => {
    // Antisune（… R' で終わる形）の R' と、J-perm（L で始まる形）など: R' に続く R が R2 でまとまる → 1 手に
    const moves = parseMoves(`${F2L} ${SUNE.slice(0, -2)} ${"R2 U R U R' U' R' U' R' U R'"}`); // Sune の R' ＋ Ub-perm の R2 = R
    const at = len(F2L) + 6;
    const merged = [...moves];
    expect(merged[at] % 3).toBe(1);
    merged[at] -= 1; // R' + R2 = R
    const start = applyMoves(solvedState(), [...merged].reverse().map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2))));
    const s = stagesOf(start, merged)!;
    expect(s.oll).toBe(at + 1);
    expect(s.pll).toBe(merged.length);
  });

  it("OLL の最後の手と PLL の最初の手が打ち消し合って消えていても、分かれる", () => {
    const moves = parseMoves(`${F2L} R U R' U R U2 ${"U R' U' R' F R2 U' R' U' R U R' F'"}`); // Sune の R' と T-perm の R が消えた
    const at = len(F2L) + 6;
    const start = applyMoves(solvedState(), [...moves].reverse().map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2))));
    const s = stagesOf(start, moves)!;
    expect(s.oll).toBe(at);
    expect(s.pll).toBe(moves.length);
  });

  it("次のペアのために一度出して入れ直したペアは、その区間のペアにならない", () => {
    // FL を入れた後、FR のペアのために R で FR・BR の列を回す（BR のペアは出て戻る）
    const alg = "L' U L U R U R' U' R U R'" + LL;
    const s = stagesOf(startOf(alg), parseMoves(alg))!;
    const lit = f2lPlan(s, len(alg)).filter((p) => p).map((p) => p!.slot.join());
    expect(lit).not.toContain("1,5"); // BR
    expect(new Set(lit.slice(3))).toEqual(new Set(["1,2"]));
  });
});
