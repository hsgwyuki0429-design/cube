// 追跡の作り直しの比べる元（docs/history.md の「追跡の作り直し 1: 240fps の実物で今の数字」）: markerDump の書き出しと、今の精密解析の答え
// （realVideo の REAL_REF）から、ソルブ中の 1 フレームあたりの数を出す。答えは本当の手順とは限らない（正解の代わり）。
//   TB_SETS="名前:書き出し.jsonl.gz:答え.json,…" [TB_SOLVE="名前=秒,…"（ソルブの始まり。省けば答えの手と手の間がいちばん長い所の後）]
//   [TB_ANGLE=70（見えるはずの面: 面の法線とカメラへの向きの角度がこれ未満）] [TB_OUT=ファイル（数を JSON で）]
//   npx vitest run -c vitest.debug.config.ts tests/debug/trackBase.debug.test.ts --silent=false
// 出すもの:
//   1 読める量: 見えるはずのマス（今の認識の面から出した姿勢で）→ 画像全体で ID が読めたマーカー → 今の認識が面に置いた ID
//   2 撮り方: いちばんカメラを向いた面の角度（0° = 真正面から 1 面）・カメラを向いた面の数（2 面以上のフレームの割合）
//   3 回している途中のフレーム（答えの手の回し始め〜回し終わり）: 回している層と残りの層の両方に ID の読めたマーカーがあるフレームの割合
//     （どのステッカーがどの層にいるかは答えの手順から。設計メモの「層に 1 枚ずつ読めれば決まる」が使えるフレーム）
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import { applyMove, faceletGeometry, moveFace, NORMAL, solvedState } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { camPoseOf, facing, latticeImg, project } from "../../src/aruco/markerFirst";
import type { RefineResult } from "../../src/vision/refine";

interface DumpFrame {
  t: number;
  mk: number[][];
  f: [number, number, number[]][];
  pose?: { R: number[]; t: number[]; f: number; err: number };
}

const q = (v: number[], p: number) => {
  if (!v.length) return Number.NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : Number.NaN);
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "-");

it("追跡の作り直しの比べる元", () => {
  const sets = (process.env.TB_SETS ?? "").split(",").filter(Boolean);
  if (!sets.length) return;
  const solveAt = new Map((process.env.TB_SOLVE ?? "").split(",").filter(Boolean).map((s) => [s.split("=")[0], Number(s.split("=")[1]) * 1000] as const));
  const angleMax = Number(process.env.TB_ANGLE ?? 70);
  const cosMax = Math.cos((angleMax * Math.PI) / 180);
  const rows: Record<string, unknown>[] = [];
  for (const set of sets) {
    const [name, dumpFile, refFile] = set.split(":");
    const lines = gunzipSync(readFileSync(dumpFile)).toString("utf8").split("\n");
    const head = JSON.parse(lines[0]) as { width: number; height: number };
    const frames = lines.slice(1).map((l) => JSON.parse(l) as DumpFrame);
    const ref = JSON.parse(readFileSync(refFile, "utf8")) as RefineResult;
    const moves = ref.moves;
    // ソルブの始まり: 指定がなければ、手と手の間がいちばん長い所（インスペクション）の後の最初の手
    let solveK = 0;
    if (solveAt.has(name)) solveK = moves.findIndex((m) => m.start >= solveAt.get(name)!);
    else {
      let gap = -1;
      for (let i = 1; i < moves.length; i++)
        if (moves[i].start - moves[i - 1].end > gap) {
          gap = moves[i].start - moves[i - 1].end;
          solveK = i;
        }
    }
    const t0 = moves[solveK].start;
    const t1 = moves[moves.length - 1].end;
    // 手ごとの、回す前の状態のステッカーの並び
    const before: Int16Array[] = [];
    let st = solvedState();
    for (const m of moves) {
      before.push(stickerIds(st));
      st = applyMove(st, m.move);
    }
    const solve = frames.filter((f) => f.t >= t0 && f.t <= t1);
    const W = head.width;
    const H = head.height;
    // 1・2
    const raw: number[] = [];
    const placed: number[] = [];
    const visible: number[] = [];
    const minAngle: number[] = [];
    const faceCount: number[] = [];
    let noMk = 0;
    let mk2 = 0;
    let noFace = 0;
    let noPose = 0;
    for (const fr of solve) {
      const ids = new Set(fr.mk.map((m) => m[0]));
      raw.push(ids.size);
      if (!ids.size) noMk++;
      if (ids.size >= 2) mk2++;
      const pl = new Set(fr.f.flatMap((f) => f[2].filter((x) => x >= 0)));
      placed.push(pl.size);
      if (!fr.f.length) noFace++;
      if (!fr.pose) {
        noPose++;
        continue;
      }
      const p = camPoseOf({ R: fr.pose.R, t: fr.pose.t as [number, number, number], err: fr.pose.err, faces: 0, focal: fr.pose.f }, W, H);
      let vis = 0;
      let nf = 0;
      let best = -1;
      for (let slot = 0; slot < 6; slot++) {
        const c = facing(p, slot);
        best = Math.max(best, c);
        if (c < cosMax) continue;
        nf++;
        for (let cell = 0; cell < 9; cell++) {
          const xy = project(p, latticeImg(slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5));
          if (xy && xy[0] >= 0 && xy[1] >= 0 && xy[0] < W && xy[1] < H) vis++;
        }
      }
      visible.push(vis);
      minAngle.push((Math.acos(Math.min(1, best)) * 180) / Math.PI);
      faceCount.push(nf);
    }
    // 3 回している途中のフレーム
    let turnFrames = 0;
    let both = 0;
    let both2 = 0; // 回していない層に 2 枚以上
    let layerOnly = 0;
    let restOnly = 0;
    let none = 0;
    const perMove: { both: number; n: number }[] = [];
    for (let i = solveK; i < moves.length; i++) {
      const m = moves[i];
      if (m.inferred || m.end - m.start < 1) continue;
      const n = NORMAL[moveFace(m.move)];
      const where = new Int16Array(54).fill(-1); // ステッカー → 層なら 1・残りなら 0
      before[i].forEach((id, f) => {
        const g = faceletGeometry(f).pos;
        where[id] = g[0] * n[0] + g[1] * n[1] + g[2] * n[2] > 0.5 ? 1 : 0;
      });
      const pm = { both: 0, n: 0 };
      for (const fr of frames) {
        if (fr.t <= m.start || fr.t >= m.end) continue;
        turnFrames++;
        pm.n++;
        let a = 0;
        let b = 0;
        for (const id of new Set(fr.mk.map((x) => x[0]))) {
          if (where[id] === 1) a++;
          else if (where[id] === 0) b++;
        }
        if (a && b) {
          both++;
          pm.both++;
          if (b >= 2) both2++;
        } else if (a) layerOnly++;
        else if (b) restOnly++;
        else none++;
      }
      if (pm.n) perMove.push(pm);
    }
    const movesAny = perMove.filter((p) => p.both > 0).length;
    const row = {
      name,
      solveMs: Math.round(t1 - t0),
      solveFrames: solve.length,
      fps: +((1000 * solve.length) / (t1 - t0)).toFixed(1),
      moves: moves.length - solveK,
      visible: +mean(visible).toFixed(2),
      raw: +mean(raw).toFixed(2),
      placed: +mean(placed).toFixed(2),
      noMarker: +(noMk / solve.length).toFixed(3),
      marker2: +(mk2 / solve.length).toFixed(3),
      noFace: +(noFace / solve.length).toFixed(3),
      noPose: +(noPose / solve.length).toFixed(3),
      angleMean: +mean(minAngle).toFixed(1),
      angleQ: [q(minAngle, 0.1), q(minAngle, 0.5), q(minAngle, 0.9)].map((x) => +x.toFixed(1)),
      faces2: +(faceCount.filter((x) => x >= 2).length / faceCount.length).toFixed(3),
      faces3: +(faceCount.filter((x) => x >= 3).length / faceCount.length).toFixed(3),
      turnFrames,
      both: +(both / turnFrames).toFixed(3),
      both2: +(both2 / turnFrames).toFixed(3),
      layerOnly: +(layerOnly / turnFrames).toFixed(3),
      restOnly: +(restOnly / turnFrames).toFixed(3),
      none: +(none / turnFrames).toFixed(3),
      movesWithBoth: `${movesAny}/${perMove.length}`,
    };
    rows.push(row);
    process.stdout.write(
      [
        `## ${name}（ソルブ ${(row.solveMs / 1000).toFixed(2)} 秒・${row.solveFrames} フレーム・${row.fps}fps・答えの手 ${row.moves}）`,
        `1 読める量（1 フレームあたり）: 見えるはずのマス ${f2(row.visible)}（姿勢が出たフレームだけ）→ ID の読めたマーカー ${f2(row.raw)} → 今の認識が面に置いた ID ${f2(row.placed)}`,
        `  マーカー 0 のフレーム ${pct(noMk, solve.length)}・2 枚以上 ${pct(mk2, solve.length)}・面 0 ${pct(noFace, solve.length)}・姿勢なし ${pct(noPose, solve.length)}`,
        `2 撮り方: いちばん向いた面の角度 平均 ${row.angleMean}°（10・50・90% ${row.angleQ.join("・")}°）・${angleMax}° 未満の面が 2 つ以上 ${pct(faceCount.filter((x) => x >= 2).length, faceCount.length)}・3 つ ${pct(faceCount.filter((x) => x >= 3).length, faceCount.length)}`,
        `3 回している途中 ${turnFrames} フレーム: 両方の層 ${pct(both, turnFrames)}（残りに 2 枚以上 ${pct(both2, turnFrames)}）・回している層だけ ${pct(layerOnly, turnFrames)}・残りだけ ${pct(restOnly, turnFrames)}・なし ${pct(none, turnFrames)}`,
        `  両方の層が 1 フレームでも読めた手 ${movesAny}/${perMove.length}`,
        "",
      ].join("\n"),
    );
  }
  if (process.env.TB_OUT) writeFileSync(process.env.TB_OUT, JSON.stringify(rows, null, 1));
});
