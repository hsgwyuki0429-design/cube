// リザルト画面の「X クロス」: 最短の X クロス（optimalXCross）を黒いボタンに書き、押すと 3D がその手順を回して見せる（見やすい向きで、
// クロスのエッジと入るペアを目立たせる）。ソルブの再生とは別の、決まった速さの再生
import { useEffect, useMemo, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { easyEyes, easyPath, evenPace } from "../cube/easyView";
import { f2lLook, slotDone, slotsFor } from "../cube/f2l";
import { holdWithDown } from "../cube/hold";
import { type CubeState, MOVE_NAMES, applyMoves, relativeMove } from "../cube/model";
import type { SolveShow } from "../cube/solveShow";
import { statesOf } from "../cube/stages";
import { optimalXCross } from "../cube/solver";
import { SolveCube } from "./SolveCube";

const LEAD_MS = 600; // 始めの止まり
const TURN_MS = 550;
const REST_MS = 300;

export interface XCross {
  moves: number[]; // キューブ固定の手
  labels: string[]; // クロスの面を下にした持ち方での名前
  show: SolveShow;
  to: number;
}

export function xcrossShow(moves: number[], face: number): XCross {
  const hold = holdWithDown(face).o;
  const labels = moves.map((m) => MOVE_NAMES[relativeMove(m, hold)]);
  const steps = moves.map((_, i) => {
    const t0 = LEAD_MS + i * (TURN_MS + REST_MS);
    return { label: labels[i], moves: [i], from: i, t0, t1: t0 + TURN_MS, hold0: hold, hold1: hold, part: 0 };
  });
  return { moves, labels, show: { steps, parts: [{ name: "", from: 0, to: steps.length }], body: [], tilt: null }, to: LEAD_MS + moves.length * (TURN_MS + REST_MS) };
}

// 計算中は "busy"、見つからなければ null
export function useXCross(start: CubeState, face: number): XCross | null | "busy" {
  const [x, setX] = useState<XCross | null | "busy">("busy");
  useEffect(() => {
    let alive = true;
    setX("busy");
    optimalXCross(start, face)
      .then((r) => alive && setX(r && r.moves.length ? xcrossShow(r.moves, face) : null))
      .catch(() => alive && setX(null));
    return () => {
      alive = false;
    };
  }, [start, face]);
  return x;
}

export function XCrossCube({ x, start, face, onStep }: { x: XCross; start: CubeState; face: number; onStep: (k: number) => void }) {
  const pace = useMemo(() => evenPace(1), []);
  const path = useMemo(() => {
    const plan = new Array(x.moves.length + 1).fill(null);
    return easyPath(easyEyes({ show: x.show, states: statesOf(start, x.moves), moves: x.moves, face, cross: x.moves.length + 1, plan, pace }), pace, x.to);
  }, [x]);
  const look = useMemo(() => {
    const end = applyMoves(start, x.moves);
    const slots = slotsFor(face).filter((s) => slotDone(end, face, s));
    const pair = slots.length ? f2lLook(face, { slot: slots[0], slots, doneAt: x.moves.length, solved: [] }) : null;
    const mask = (colors: number[]) => (colors.length === 2 && colors.includes(face) ? "pair" : (pair?.(colors) ?? "rest"));
    return () => mask;
  }, [x]);
  return <SolveCube show={x.show} start={start} moves={x.moves} from={0} to={x.to} pace={pace} path={path} look={look} api={(a) => a.playFrom(0)} onStep={onStep} onTurn={(ms) => controller.turnSound(ms)} />;
}
