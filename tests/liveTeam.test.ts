// ソルブ中の推定を 8 本並べる多数決（src/track/liveTeam.ts）: 手順を追うこと、外れた 1 本を合わせ直すこと、エンジンが間のフレームの変化を返すこと
import { beforeAll, describe, expect, it } from "vitest";
import { ARUCO_REFS } from "../src/aruco/palette";
import { MOVE_NAMES, applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { TrackerEngine } from "../src/track/engine";
import { LiveState } from "../src/track/liveState";
import { LiveTeam } from "../src/track/liveTeam";
import type { SightFrame } from "../src/track/sight";
import type { CV } from "../src/vision/image";
import { loadTestOpenCv } from "./cv";
import { EYES, sightOf as render } from "./sightRender";

let cv: CV;
beforeAll(async () => {
  cv = await loadTestOpenCv();
}, 120000);

const cache = new Map<string, SightFrame>();
const sightOf = (moves: string, t: number): SightFrame => {
  let s = cache.get(moves);
  if (!s) cache.set(moves, (s = render(cv, moves, 0, EYES.three)));
  return { ...s, t };
};
const ALG = "R U R' U'";
const upto = (k: number) => parseMoves(ALG).slice(0, k).map((m) => MOVE_NAMES[m]).join(" ");

describe("8 本の多数決", () => {
  it("1 枚ずつ配っても手順を追い、違う状態から始まった 1 本は多数に合わせ直す", () => {
    let k = 0;
    const made: LiveState[] = [];
    const team = new LiveTeam(() => {
      const live = new LiveState(k++ === 0 ? applyMoves(solvedState(), "L2 D2 B2") : solvedState(), 0, 0, [], null);
      made.push(live);
      return live;
    });
    let t = 0;
    for (let i = 0; i <= 4; i++) for (let f = 0; f < 48; f++) team.push((t += 4), sightOf(upto(i), t), f < 4);
    const want = applyMoves(solvedState(), ALG);
    expect(statesEqual(team.leader.display(), want)).toBe(true);
    for (const l of made) expect(statesEqual(l.display(), want)).toBe(true);
  }, 120000);

  it("エンジン: 始める前の間のフレームは使わず、始めたら間のフレームで変わった状態を 1 回だけ返す", () => {
    const engine = new TrackerEngine(solvedState(), ARUCO_REFS, { pieces: false, liveTeam: true });
    expect(engine.pushExtra(1, sightOf("", 1), false)).toBeNull();
    engine.setOptions({ pieces: true });
    expect(engine.team).not.toBeNull();
    let t = 1000;
    for (let f = 0; f < 16; f++) engine.pushExtra((t += 4), sightOf("", t), false);
    const ups = Array.from({ length: 24 }, () => engine.pushExtra((t += 4), sightOf("R", t), false)).filter((u) => u !== null);
    expect(ups.length).toBeGreaterThan(0);
    expect(ups.length).toBeLessThan(4);
    expect(statesEqual(Uint8Array.from(ups[ups.length - 1].state), applyMoves(solvedState(), "R"))).toBe(true);
    // やめたら、その状態をふだんの追跡に戻す
    engine.setOptions({ pieces: false });
    expect(engine.team).toBeNull();
    expect(statesEqual(engine.decoder.best().state, applyMoves(solvedState(), "R"))).toBe(true);
  }, 120000);
});
