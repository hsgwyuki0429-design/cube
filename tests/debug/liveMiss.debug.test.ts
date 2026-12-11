// ライブの 3D が本当の状態と合わない時間を、原因ごとに分ける（docs/history.md の「ライブの外れの内訳」）。本体は変えない。
// 材料は realVideo.debug.test.ts で書き出したもの: REAL_NOLIVE=0 の REAL_READINGS（録画の全フレームをライブの認識に通した読み）と REAL_REF（精密解析の答え）。
//   LM_DIR=フォルダ LM_SETS="名前.live.json:名前.ref.json,…" npx vitest run -c vitest.debug.config.ts tests/debug/liveMiss.debug.test.ts --silent=false
// 正解: 精密解析の答え（手と時刻）。推定（inferred）の手の前後（前の手の回し終わり〜次の手の回し始め）は「正解が怪しい」として別に数える。
// 一致の決まりは liveReplay と同じ（時刻 t に出した状態が、t − 300ms〜t の本当の状態のどれかと同じ。回し始めた手は回し終えたとみなしてよい）。
// 数える範囲も同じ（最初の手の回し始め〜最後の手の回し終わり + 1 秒）。
// 2 つの物差し:
//   追跡 = 追跡が 3D に出す状態（liveReplay の「一致」。engine.live.display()・view・一番の仮説）
//   3D = 3D の見せ方（src/ui/liveShow.ts）を 3D の待ち行列の模擬（tests/liveShowSim.ts）に通した、実際に 3D に出ていた状態（回している層は回す前）
// 外れの分け方（上から先に当てはまったもの。重なりも別に出す）:
//   怪しい = 正解が推定の区間
//   c 見失い = 追跡が lost・uncertain、か読みに面がない状態が 250ms 以上続いている
//   d 作り変え = 作り変え（snap: base が変わった・表示だけの作り変え view）から 1 秒以内か、view の間
//   b 見せ方 = 追跡は合っているのに 3D が合わない（3D の物差しだけ）
//   e ソルブ中の推定（engine.live）が違う: e1 一番の仮説の取り得る位置に正解がある（決まらないピースの置き方の見込みが違う）・
//     e2 ほかの仮説にある・e3 どの仮説にもない
//   a 今までの追跡（デコーダ）の一番の仮説が違う: a1 ほかの仮説に正解がある・a2 どの仮説にもない
// 場面の印（外れの時間に）: 面の数（読みの面 0・1・2 以上）・速い（本当の手が前後 0.5 秒に 3 手以上）・回している途中（本当の手の回し始め〜回し終わり）・
//   持ち替え（読みと正解から決めたカメラの姿勢が前後 300ms で変わった）
// 上限:
//   LM_ORACLE=faces: 読みの面のマスを全部、正解の ID と向きにする（面のないフレームはそのまま）
//   LM_ORACLE=every: さらに面のないフレームにも、最後に面があったフレームの面（スロットと外枠）で正解を読ませる
//   LM_TRUTHSHOW=1: 正解の手を、回し終わり + 遅れ（0・150・300ms）に届いた手として 3D の見せ方に渡す（見た手として回す・塗り替えの 2 通り）
// LM_PIECES='{"resyncN":3}'（推定の設定: 案 1）・LM_ENGINE='{"piecesMix":true}'（追跡の設定に足す: 案 2）
// LM_OLD=1: ソルブ中の推定に切り替えない（今までの追跡のまま。liveReplay の LIVE_OLD=1）
// LM_GAIN=1（写っているのに使えていない面: 置き方の決まらないフレームを、どの読みにカメラを向いた面の層の外のステッカーがあるかで分ける）・
// LM_GAIN_ORACLE=center|centerR|rdet|held|selfC|selfCR（正解の隣の面・センターを読みに足した上限: tests/debug/lib/faceGain.ts）。どちらも LM_SETS の
//   3 つ目に realVideo の REAL_FUNNEL（精密解析の毎フレームの検出）を渡す: LM_SETS="名前.live.json:名前.ref.json:名前.funnel.json"
//   （docs/history.md の「写っているのに使えていない面」）
// LM_GAUGE=1: 対戦向けの物差し（映る面・到達段階・ピース・節目の遅れ: lib/liveGauge.ts。=2 で段階の変わり目も）。
//   LM_PROGRESS='{"oll":0.3}'（段階を見たマスで確かめる: lib/progress.ts の ProgressOptions）
// LM_SEQ=1: 画面の「回した手」を精密解析の答えと並べて比べる（合う・量違い・抜け・余分・書き換え。段階ごと: lib/liveSeq.ts）と、3D の外れを
//   段階（クロス・F2L・最後の層）と形（遅れ・1 手違い・最後の層の向きだけ・ほか）・映る面・直接読めた ID がどちらに合うかで分ける。=2 で手の並べ方も
//   （docs/history.md の「ライブの手順と見えている面」）
// LM_FIX=1|2: 表示の手当ての模擬（3D が読みと 2 枚以上食い違うフレームが LM_FIX_N（既定 2）枚続いたら、1〜2 手足して読みに合う状態が 1 つに
//   決まればそれを出す。LM_FIX_COLOR=1 で ID ではなく色で比べる）。LM_LIVEFIX=1 は本体の手当て（src/ui/liveFix.ts・?livefix=1）を 3D の模擬に通す（LM_LIVEFIX_BUSY=ms で FIX_BUSY_MS を変える）
// LM_OUT=ファイル（1 本 1 行の JSON）・LM_DUMP=1（外れの続いた区間 300ms 以上を 1 行ずつ）・LM_TRACE=秒,秒（その間のフレームごとの推定の様子）
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { ARUCO_REFS } from "../../src/aruco/palette";
import { FACE_TURN, IDENTITY, type Mat3, MOVE_NAMES, NORMAL, VIEW, apply, applyMove, faceOfNormal, faceletAt, faceletGeometry, moveAmount, moveFace, mul, statesEqual } from "../../src/cube/model";
import { stickerIds } from "../../src/cube/stickers";
import { TrackerEngine } from "../../src/track/engine";
import { hypOf, liveFrame, readAgreement } from "../../src/track/liveState";
import { viewMetrics } from "../../src/vision/captureMetrics";
import type { FaceReading, FrameReading } from "../../src/track/observer";
import { EXPECT_ROT } from "../../src/track/pieces/model";
import { CELL_TURN, type SightFace, type SightFrame } from "../../src/track/sight";
import { slotsPlausible } from "../../src/track/slotCheck";
import type { RefineResult } from "../../src/vision/refine";
import { StartDetector } from "../../src/app/startDetect";
import { LiveShow, seenMoves } from "../../src/ui/liveShow";
import { LiveFix } from "../../src/ui/liveFix";
import { SimScene } from "../liveShowSim";
import { crossFaceOf } from "../../src/cube/analysis";
import { LiveGauge, STAGES, stageOf, truthStageTimes } from "./lib/liveGauge";
import { ProgressTracker } from "./lib/progress";
import { LiveSeq, visibleMoves } from "./lib/liveSeq";
import { liveEngineOptions } from "./liveReplay.debug.test";
import { SLOT_FACE2, centerFaceOf, inLayer, locOf, neighborFace } from "./lib/faceGain";
const OPP = [3, 4, 5, 0, 1, 2];
// キューブ全体の回転 24 通り（0 = 回さない）と、回した状態（色はセンターの面で塗り直す）
const WHOLE: Mat3[] = (() => {
  const out: Mat3[] = [IDENTITY];
  const k = (m: Mat3) => m.join(",");
  const seen = new Set([k(IDENTITY)]);
  for (let i = 0; i < out.length; i++)
    for (const g of [FACE_TURN[0], FACE_TURN[1], FACE_TURN[2]]) {
      const m = mul(g, out[i]);
      if (!seen.has(k(m))) {
        seen.add(k(m));
        out.push(m);
      }
    }
  return out;
})();
function rotateBy(s: Uint8Array, m: Mat3): Uint8Array {
  const perm = NORMAL.map((n) => faceOfNormal(apply(m, n)));
  const out = new Uint8Array(54);
  for (let i = 0; i < 54; i++) {
    const g = faceletGeometry(i);
    out[faceletAt(apply(m, g.pos), apply(m, g.normal))] = perm[s[i]];
  }
  return out;
}

const LAG = 300;
type Reading = FrameReading & { sight?: SightFrame; unslotted?: SightFrame };

// 正解の並び: S[j] = j 手を回した後の状態（色）・P[j] = その状態のマスにあるステッカーの ID
interface Truth {
  moves: RefineResult["moves"];
  S: Uint8Array[];
  P: Uint8Array[];
  turns: Int8Array[]; // turns[j][面] = j 手までにその面を回した量（mod 4）
  suspect: [number, number][];
}
function buildTruth(st0: Uint8Array, res: RefineResult): Truth {
  const S: Uint8Array[] = [st0];
  const P: Uint8Array[] = [Uint8Array.from(stickerIds(st0))];
  const turns = [new Int8Array(6)];
  for (const m of res.moves) {
    S.push(Uint8Array.from(applyMove(S[S.length - 1], m.move)));
    P.push(Uint8Array.from(applyMove(P[P.length - 1], m.move)));
    const tt = Int8Array.from(turns[turns.length - 1]);
    tt[moveFace(m.move)] = (tt[moveFace(m.move)] + moveAmount(m.move)) & 3;
    turns.push(tt);
  }
  const suspect: [number, number][] = [];
  res.moves.forEach((m, j) => {
    if (!m.inferred) return;
    suspect.push([res.moves[j - 1]?.end ?? m.start - LAG, res.moves[j + 1]?.start ?? m.end + LAG]);
  });
  return { moves: res.moves, S, P, turns, suspect };
}
// 時刻 t に出した状態と比べてよい本当の状態の番号（t − lag〜t。liveReplay の matches と同じ決まり）
function candidates(tr: Truth, t: number, lag: number): number[] {
  const out: number[] = [];
  const ms = tr.moves;
  for (let j = 0; j <= ms.length; j++) {
    const began = j === 0 || ms[j - 1].start <= t;
    if (!began) break;
    const still = j === ms.length || ms[j].end > t - lag;
    if (still) out.push(j);
  }
  return out;
}
// 読みの正解に使う状態: 回している途中の手は真ん中で切り替える
function stateAt(tr: Truth, t: number): number {
  let j = 0;
  while (j < tr.moves.length && (tr.moves[j].start + tr.moves[j].end) / 2 <= t) j++;
  return j;
}

// カメラの面のスロット s が姿勢 o で見せる面と、格子の回し方 r（CELL_TURN）
const SLOT_FACE = new Int8Array(24 * 6 * 2).fill(-1);
for (let o = 0; o < 24; o++)
  for (let s = 0; s < 6; s++) {
    const face = Math.floor(VIEW[(o * 6 + s) * 9 + 4] / 9);
    for (let r = 0; r < 4; r++) {
      let ok = true;
      for (let c = 0; c < 9 && ok; c++) {
        const p = VIEW[(o * 6 + s) * 9 + c];
        if (Math.floor(p / 9) !== face || CELL_TURN[r * 9 + c] !== p % 9) ok = false;
      }
      if (ok) {
        SLOT_FACE[(o * 6 + s) * 2] = face;
        SLOT_FACE[(o * 6 + s) * 2 + 1] = r;
      }
    }
  }

// 読みに一番合う姿勢（読めた ID の一致 − 食い違い）。回している途中（前後 150ms）は前後どちらの状態でもよい。同点なら回し終わった方の状態で
// 合う姿勢（1 面だけ見えているとき、その面を回したのとキューブを回したのは同じ見え方になる）
function poseOf(r: Reading, tr: Truth): number {
  const jt = stateAt(tr, r.t);
  const js = [jt];
  if (jt > 0 && tr.moves[jt - 1].end + 150 >= r.t) js.push(jt - 1);
  if (jt < tr.moves.length && tr.moves[jt].start - 150 <= r.t) js.push(jt + 1);
  let best = -1;
  let bestScore = 4; // 2 マス以上の差
  for (let o = 0; o < 24; o++) {
    let score = -Infinity;
    for (const j of js) {
      let sc = 0;
      for (const f of r.faces)
        (f.ids ?? []).forEach((id, c) => {
          if (id < 0) return;
          sc += tr.P[j][VIEW[(o * 6 + f.slot) * 9 + c]] === id ? 2 : -2;
        });
      score = Math.max(score, sc + (j === jt ? 1 : 0));
    }
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  return best;
}

// 正解の読み（面 1 つ）。センターの向きは phi0 + 符号 × 回した量（読みから合わせる: calib）
interface Calib {
  sign: number;
  phi0: number[];
}
// modes: wrong（読み違いの ID を正解に）・direct（正しい ID で向きのないマス = 直接は読んでいない ID に正解の向きを付ける）・fill（読めない
// マスに正解の ID と向き）・held（1 列・1 枚の面も全部のマス。ほかは 1 列・1 枚の面の読めないマスは埋めない）・rest（本当の手を回していない
// フレームだけ。回している間は 1 つの状態で読みの正解を決められない）・noface（面のないフレームに前の面）
function oracleFace(f: FaceReading, sf: SightFace | undefined, o: number, P: Uint8Array, turns: Int8Array, calib: Calib, modes: Set<string>): { f: FaceReading; sf?: SightFace } {
  const face = SLOT_FACE[(o * 6 + f.slot) * 2];
  const rr = SLOT_FACE[(o * 6 + f.slot) * 2 + 1];
  const ids = [...(f.ids ?? new Array<number>(9).fill(-1))];
  const rot = sf ? [...sf.rot] : new Array<number>(9).fill(-1);
  const valid = [...f.valid];
  const labs = [...f.labs];
  const fill = modes.has("fill") && (!sf?.held || modes.has("held"));
  for (let c = 0; c < 9; c++) {
    const p = VIEW[(o * 6 + f.slot) * 9 + c];
    const s = P[p];
    const tRot = c === 4 ? (((calib.phi0[face] + calib.sign * turns[face]) % 4) + 4 + rr) & 3 : (EXPECT_ROT[s * 54 + p] + rr) & 3;
    const id = ids[c];
    if (id >= 0 && id !== s) {
      if (!modes.has("wrong")) continue;
      ids[c] = s;
      if (rot[c] >= 0) rot[c] = tRot;
    } else if (id === s) {
      if (rot[c] < 0 && modes.has("direct")) rot[c] = tRot;
      else if (rot[c] >= 0) rot[c] = tRot;
    } else {
      if (!fill) continue;
      ids[c] = s;
      rot[c] = tRot;
    }
    valid[c] = true;
    labs[c] = [...ARUCO_REFS[Math.floor(s / 9)]] as FaceReading["labs"][number];
  }
  const nf: FaceReading = { ...f, ids, valid, labs, ...(f.masked ? { masked: f.masked.map((m, c) => m && ids[c] < 0) } : {}) };
  return { f: nf, sf: sf ? { ...sf, ids, rot } : undefined };
}

it("ライブの外れの内訳", () => {
  const dir = process.env.LM_DIR ?? ".";
  const sets = (process.env.LM_SETS ?? "").split(",").filter(Boolean);
  // LM_ORACLE: faces = wrong,direct,fill,held・every = faces + 面のないフレーム（noface）。ほかは組み合わせを並べる（例 wrong,direct）
  const oracle = process.env.LM_ORACLE ?? "";
  const modes = new Set(oracle === "faces" ? ["wrong", "direct", "fill", "held"] : oracle === "every" ? ["wrong", "direct", "fill", "held", "noface"] : oracle.split(",").filter(Boolean));
  for (const set of sets) {
    const [rd, rf, rfun] = set.split(":");
    // 3 つ目: realVideo の REAL_FUNNEL（精密解析の毎フレームの検出 R。LM_GAIN・LM_GAIN_ORACLE で使う）
    const rdet = new Map<number, number[]>();
    if (rfun) for (const f of (JSON.parse(readFileSync(`${dir}/${rfun}`, "utf8")) as { frames: { tag: string; t: number; det: number[][] }[] }).frames) if (f.tag === "R") rdet.set(f.t, f.det.map((d) => d[0]));
    const { start, readings: raw } = JSON.parse(readFileSync(`${dir}/${rd}`, "utf8")) as { start: number[]; readings: Reading[] };
    const res = JSON.parse(readFileSync(`${dir}/${rf}`, "utf8")) as RefineResult;
    const st0 = Uint8Array.from(start);
    const tr = buildTruth(st0, res);
    const s0 = res.start ?? res.moves[0]?.start ?? Infinity;
    const s1 = (res.end ?? res.moves[res.moves.length - 1]?.end ?? -Infinity) + 1000;
    const name = rd.replace(/\.live\.json$/, "");

    // 姿勢（読みと正解から）と、読みの正解の確かめ
    const pose = raw.map((r) => (r.faces.length ? poseOf(r, tr) : -1));
    const check = { ids: 0, idOk: 0, rots: 0, rotOk: 0 };
    const frameCheck = raw.map(() => [0, 0]); // フレームごとの [直接読めた ID, 正解と同じ]
    const centerObs: { face: number; turns: number; phi: number }[] = [];
    raw.forEach((r, i) => {
      const o = pose[i];
      if (o < 0 || !r.sight) return;
      const P = tr.P[stateAt(tr, r.t)];
      const turns = tr.turns[stateAt(tr, r.t)];
      for (const sf of r.sight.faces) {
        const face = SLOT_FACE[(o * 6 + sf.slot) * 2];
        const rr = SLOT_FACE[(o * 6 + sf.slot) * 2 + 1];
        sf.ids.forEach((id, c) => {
          if (id < 0 || sf.rot[c] < 0) return;
          const p = VIEW[(o * 6 + sf.slot) * 9 + c];
          check.ids++;
          frameCheck[i][0]++;
          if (P[p] !== id) return;
          check.idOk++;
          frameCheck[i][1]++;
          if (c === 4) {
            centerObs.push({ face, turns: turns[face], phi: (sf.rot[4] - rr + 4) & 3 });
            return;
          }
          check.rots++;
          if (((EXPECT_ROT[id * 54 + p] + rr) & 3) === sf.rot[c]) check.rotOk++;
        });
      }
    });
    // センターの向き: 符号と最初の向きを読みに合わせる
    let calib: Calib = { sign: 1, phi0: [0, 0, 0, 0, 0, 0] };
    let calibOk = -1;
    for (const sign of [1, -1]) {
      const phi0 = [0, 1, 2, 3, 4, 5].map((face) => {
        const votes = [0, 0, 0, 0];
        for (const x of centerObs) if (x.face === face) votes[(((x.phi - sign * x.turns) % 4) + 4) & 3]++;
        return votes.indexOf(Math.max(...votes));
      });
      const ok = centerObs.filter((x) => ((((phi0[x.face] + sign * x.turns) % 4) + 4) & 3) === x.phi).length;
      if (ok > calibOk) {
        calibOk = ok;
        calib = { sign, phi0 };
      }
    }

    // 正解の読み（上限）
    let readings = raw;
    if (oracle) {
      let last: Reading | null = null;
      let lastO = -1;
      readings = raw.map((r, i) => {
        const o = pose[i] >= 0 ? pose[i] : lastO;
        let base: Reading = r;
        if (!r.faces.length && modes.has("noface") && last) base = { ...last, t: r.t, sight: last.sight ? { ...last.sight, t: r.t } : undefined, unslotted: undefined };
        if (o < 0 || !base.faces.length) return r;
        // rest: 本当の手を回している間（回し始め − 50ms〜回し終わり + 50ms）は読みをそのまま
        if (modes.has("rest") && tr.moves.some((m) => m.start - 50 <= r.t && m.end + 50 >= r.t)) return r;
        const j = stateAt(tr, r.t);
        const faces: FaceReading[] = [];
        const sfaces: SightFace[] = [];
        for (const f of base.faces) {
          const sf = base.sight?.faces.find((x) => x.slot === f.slot);
          const of = oracleFace(f, sf, o, tr.P[j], tr.turns[j], calib, modes);
          faces.push(of.f);
          if (of.sf) sfaces.push(of.sf);
        }
        if (r.faces.length) {
          last = r;
          lastO = o;
        }
        return { ...base, t: r.t, faces, sight: base.sight ? { ...base.sight, t: r.t, faces: sfaces } : undefined, unslotted: undefined };
      });
    }

    // LM_GAIN_ORACLE: 置き方の決まらないフレーム（センター 1 つの面があり、2 面で置き方が決まらない）に、正解の隣の面を足す
    //   center = 隣の面のセンターだけ（置き方が決まったら）・centerR = 精密解析の検出に隣のセンターがあったフレームだけ・
    //   rdet = 精密解析の検出にあった隣の面のステッカー（その面の今の読みも正解にして 1 つにまとめる）・held = ライブの 1 列の面のステッカーを隣の面として
    const gainModes = new Set((process.env.LM_GAIN_ORACLE ?? "").split(",").filter(Boolean));
    const gainAdded = { frames: 0, faces: 0, ids: 0, self: 0 };
    if (gainModes.size) {
      const g0 = tr.moves[0]?.start ?? Infinity;
      const g1 = tr.moves[tr.moves.length - 1]?.end ?? -Infinity;
      readings = readings.map((r0, i) => {
        let r = r0;
        const o = pose[i];
        if (!r.sight || o < 0 || r.t < g0 || r.t > g1) return r;
        const lf0 = liveFrame(r.sight);
        if (lf0.groups.some((g) => g.mode === 0 && g.faces.filter((f) => !f.held).length >= 2)) return r;
        // selfC = センターの読めていない面（直接読んだマスが一番多い面）に正解のセンターを入れる・selfCR = 精密解析の検出にそのセンターがあったときだけ
        if ((gainModes.has("selfC") || gainModes.has("selfCR")) && !centerFaceOf(r.sight.faces)) {
          let big: SightFace | null = null;
          let bn = 0;
          for (const f of r.sight.faces) {
            const n = f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0).length;
            if (!f.held && f.quad?.length === 8 && n > bn) [big, bn] = [f, n];
          }
          const face = big ? SLOT_FACE2[(o * 6 + big.slot) * 2] : -1;
          const det0 = new Set(rdet.get(r.t) ?? []);
          if (big && face >= 0 && (gainModes.has("selfC") || det0.has(face * 9 + 4))) {
            const j0 = stateAt(tr, r.t);
            const rr = SLOT_FACE2[(o * 6 + big.slot) * 2 + 1];
            const ids = [...big.ids];
            const rot = [...big.rot];
            ids[4] = face * 9 + 4;
            rot[4] = (((((calib.phi0[face] + calib.sign * tr.turns[j0][face]) % 4) + 4) % 4) + rr) & 3;
            const nf = { ...big, ids, rot };
            r = { ...r, sight: { ...r.sight, faces: r.sight.faces.map((f) => (f === big ? nf : f)) } };
            gainAdded.self++;
          }
        }
        const main = centerFaceOf(r.sight!.faces);
        if (!main) return r;
        const mainFace = SLOT_FACE2[(o * 6 + main.slot) * 2];
        if (mainFace < 0 || Math.floor(main.ids[4] / 9) !== mainFace) return r;
        const j = stateAt(tr, r.t);
        const P = tr.P[j];
        const det = new Set(rdet.get(r.t) ?? []);
        const sgt = r.sight!;
        const heldIds = new Set(sgt.faces.filter((f) => f.held).flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0)));
        let faces = sgt.faces;
        let added = 0;
        for (let k = 0; k < 4; k++) {
          const probe = neighborFace(main, o, k, P, tr.turns[j], calib, null);
          if (!probe) continue;
          const nb = probe.nb;
          const nbCenter = nb * 9 + 4;
          // 今の読みでこの面にある（センターなしの面・接した面）ステッカー
          const liveOn = faces.filter((f) => f !== main && !f.held && SLOT_FACE2[(o * 6 + f.slot) * 2] === nb);
          const liveIds = new Set(liveOn.flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0)));
          let want: ((p: number) => boolean) | null = null;
          if (gainModes.has("center")) want = (p) => p % 9 === 4 || liveIds.has(P[p]);
          if (gainModes.has("centerR") && det.has(nbCenter)) want = (p) => p % 9 === 4 || liveIds.has(P[p]);
          if (gainModes.has("rdet")) {
            const w0 = want;
            want = (p) => (w0 ? w0(p) : false) || det.has(P[p]) || liveIds.has(P[p]);
          }
          if (gainModes.has("held")) {
            const w1 = want;
            want = (p) => (w1 ? w1(p) : false) || heldIds.has(P[p]) || liveIds.has(P[p]);
          }
          if (!want) continue;
          const nf = neighborFace(main, o, k, P, tr.turns[j], calib, want);
          if (!nf) continue;
          // 足すのは今の読みにない ID があるときだけ
          const fresh = nf.face.ids.filter((x) => x >= 0 && !liveIds.has(x)).length;
          if (!fresh) continue;
          faces = [...faces.filter((f) => !liveOn.includes(f)), nf.face];
          added++;
          gainAdded.ids += fresh;
        }
        if (!added) return r;
        gainAdded.frames++;
        gainAdded.faces += added;
        return { ...r, sight: { ...sgt, faces } };
      });
    }

    const engine = new TrackerEngine(st0, ARUCO_REFS, { ...liveEngineOptions(), ...JSON.parse(process.env.LM_ENGINE || "{}") });
    const solveMs: number[] = []; // 推定に切り替えた後の追跡の 1 フレームの時間
    const starter = new StartDetector();
    let switched = -1;
    engine.setOptions({ pieces: false });
    const show = new LiveShow();
    const sim = new SimScene(st0);
    let lastU: ReturnType<typeof engine.push> = null;
    let lastFaceT = -Infinity;
    let lastSnapT = -Infinity;
    let snapKey = "";
    let lastRecov = 0;
    let lastRecovT = -Infinity;
    const T = { counted: 0, ok: 0 };
    const placeTally: Record<string, number[]> = {};
    const priorTally: Record<string, number> = {};
    const oneEvents: Record<string, number> = {}; // 1 面で見た同じ面の、前に見たときからの正解の変化（フレームの数）
    const oneSeen: ({ t: number; r: number; turn: number; ang: { id: number; cum: number } | null; md?: number } | null)[] = new Array(6).fill(null);
    const markEvents: Record<string, number> = {};
    // センターの見えた面ごとの、外枠の向き（90° で割った余りをつないだ角度。前のフレームから 100ms 以内に続けて見えたときだけつなぐ）
    const angChain: ({ id: number; cum: number; last: number; t: number } | null)[] = new Array(6).fill(null);
    let angId = 0;
    const estEvents: Record<string, number> = {};
    const estSeen: ({ t: number; r: number } | null)[] = new Array(6).fill(null); // センター 1 つの面の、続きの既定と仮説の選んだ置き方（時間）
    const sure2: Record<string, number> = {};
    const viewStat: Record<string, { t: number; miss3d: number; missT: number; edge: number[]; cos: number[]; cy: number[]; cx: number[]; out: number; n: number }> = {};
    const gainOn = !!process.env.LM_GAIN;
    const gain: Record<string, { t: number; miss3d: number; turning: number }> = {};
    let gainT = 0;
    const rTimes = [...rdet.keys()].sort((a, b) => a - b);
    const nearestR = (t: number) => {
      let lo = 0;
      let hi = rTimes.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (rTimes[m] < t) lo = m + 1;
        else hi = m;
      }
      return Math.abs((rTimes[lo] ?? Infinity) - t) <= 20 ? rTimes[lo] : -1;
    };
    const oneRuns: number[] = []; // 2 面以上の読みのない間（1 面・面なし）の続いた長さ
    let oneRun: { a: number; b: number } | null = null; // 推定の追跡の外れの時間を、2 面以上の置き方の決まった読みで分ける // [正しい, 違う, 置いていない]（直接読めたマスの数）
    const D = { counted: 0, ok: 0 };
    // LM_GAUGE=1: 対戦向けの物差し（映る面・手前の 3 面・段階・ピース・節目の遅れ。lib/liveGauge.ts）
    const crossF = crossFaceOf(st0, tr.moves.map((m) => m.move));
    const gauge = process.env.LM_GAUGE ? new LiveGauge(crossF) : null;
    // LM_SEQ=1: 画面の「回した手」を精密解析の答えと並べて比べる（lib/liveSeq.ts）
    const seq = process.env.LM_SEQ ? new LiveSeq() : null;
    const liveFix = process.env.LM_LIVEFIX ? new LiveFix() : null; // 本体の表示の手当て（src/ui/liveFix.ts。?livefix=1）
    const fixOn = !!process.env.LM_FIX;
    const fixDepth = Number(process.env.LM_FIX || 0);
    const fixN = Number(process.env.LM_FIX_N || 2);
    let fix: { from: Uint8Array; state: Uint8Array } | null = null;
    let fixStreak = 0;
    let fixCount = 0;
    let fixAmb = 0;
    // 状態 x が直接読めた ID と食い違う数（一番合う姿勢で）と、読めた数
    const contra = (x: Uint8Array, sfs: SightFace[]) => {
      const P = process.env.LM_FIX_COLOR ? Array.from(x, (v) => v) : stickerIds(x);
      const col = !!process.env.LM_FIX_COLOR;
      let bad = Infinity;
      let n = 0;
      for (let o = 0; o < 24; o++) {
        let b = 0;
        n = 0;
        for (const f of sfs)
          f.ids.forEach((id, c) => {
            if (id < 0 || f.rot[c] < 0) return;
            n++;
            if (P[VIEW[(o * 6 + f.slot) * 9 + c]] !== (col ? Math.floor(id / 9) : id)) b++;
          });
        bad = Math.min(bad, b);
      }
      return { bad: n ? bad : 0, n };
    };
    const seqMiss: Record<string, number> = {};
    const seqCam: Record<string, number> = {};
    const seqRead: Record<string, number> = {}; // 3D の外れのフレームで、直接読めた ID がどちらに合うか // 3D の段階と外れ方ごとの、映る面が合った・違った時間
    const PHASE = ["クロス", "F2L", "F2L", "F2L", "F2L", "最後の層"];
    const phaseOfT = (t: number) => PHASE[Math.min(5, truthReached[stateAt(tr, t)])];
    let lastPose = -1;
    // LM_PROGRESS='{"oll":0.3}' など: 段階を見たマスで確かめる（lib/progress.ts）。3D の向きは本体と同じく frameOrient を 2 フレーム続いてから
    const progress = process.env.LM_PROGRESS ? new ProgressTracker(crossF, JSON.parse(process.env.LM_PROGRESS)) : null;
    let dispO = -1;
    let pendO = -1;
    let pendN = 0;
    const truthReached: number[] = [];
    tr.S.forEach((s, j) => truthReached.push(Math.max(j ? truthReached[j - 1] : 0, stageOf(s, crossF))));
    const cls: Record<string, number> = {}; // 追跡の物差しの外れ
    const clsD: Record<string, number> = {}; // 3D の物差しの外れ
    const flags: Record<string, number> = {}; // 追跡の外れの重なり（それぞれ当てはまる時間）
    const tags: Record<string, number> = {}; // 追跡の外れ（怪しい以外）の場面
    const tagAll: Record<string, number> = {}; // 数えた全部の時間の場面（比べる用）
    let suspectT = 0;
    const agree = { miss: [0, 0], ok: [0, 0], shown: [0, 0], pMiss: [0, 0, 0, 0], pOk: [0, 0, 0, 0] }; // 追跡の外れ・合っているフレームで、直接読めた ID が正解と同じだった割合（正解が怪しくないか）
    let dOnlyOk = 0; // 追跡は外れ・3D は合う
    const runs: { a: number; b: number; c: Record<string, number> }[] = [];
    let run: { a: number; b: number; c: Record<string, number> } | null = null;
    const add = (o: Record<string, number>, k: string, v: number) => {
      o[k] = (o[k] ?? 0) + v;
    };
    for (let i = 0; i < readings.length; i++) {
      let r = readings[i];
      const sight = r.sight;
      for (const f of sight?.faces ?? []) {
        if (f.held || f.quad?.length !== 8 || f.ids[4] < 0 || f.rot[4] < 0 || f.ids[4] % 9 !== 4) continue;
        const F = Math.floor(f.ids[4] / 9);
        const a = (Math.atan2(f.quad[3] - f.quad[1], f.quad[2] - f.quad[0]) * 180) / Math.PI;
        const c = angChain[F];
        if (c && r.t - c.t <= 100) {
          let d = (((a - c.last) % 90) + 135) % 90 - 45;
          if (d < -45) d += 90;
          angChain[F] = { id: c.id, cum: c.cum + d, last: a, t: r.t };
        } else angChain[F] = { id: ++angId, cum: 0, last: a, t: r.t };
      }
      if (sight && r.faces.length && !slotsPlausible(sight)) r = { ...r, faces: [] };
      if (switched < 0) starter.frame(r.t, sight, st0);
      const pa = performance.now();
      const u = engine.push(r, sight, r.unslotted);
      if (switched >= 0) solveMs.push(performance.now() - pa);
      if (!process.env.LM_OLD && switched < 0 && u && starter.push(u, 0, r.t) !== null) {
        engine.setOptions({ pieces: JSON.parse(process.env.LM_PIECES || "{}") });
        switched = r.t;
      }
      if (u) lastU = u;
      if (u && seq) seq.push(r.t, u.moves, u.confirmed);
      sim.advance(r.t);
      const uu = u ?? (show.held ? lastU : null);
      if (uu) {
        const doApply = () =>
          show.apply(sim, {
          epoch: 1,
          setupMoves: [],
          moves: uu.moves.map((m) => m.move),
          moveSeen: seenMoves(uu.moves, uu.timings),
          ...(uu.agreed !== undefined ? { agreed: uu.agreed, now: r.t } : {}),
          base: uu.base ?? { n: 0, at: 0, state: st0 },
          view: uu.view,
        });
        if (liveFix) liveFix.wrap(sim, doApply);
        else doApply();
      }
      sim.advance(r.t);
      if (liveFix) liveFix.frame(sim, raw[i].sight?.faces, r.t, process.env.LM_LIVEFIX_BUSY ? Number(process.env.LM_LIVEFIX_BUSY) : undefined);
      // LM_FIX=1|2: 表示の手当ての試し（本体は変えていない）。3D の状態が直接読めた ID と 2 枚以上食い違うフレームが LM_FIX_N 枚続いたら、
      // 3D の状態に 1 手（2 なら 2 手まで）足して読みと食い違わなくなる状態が 1 つに決まれば、3D が次に変わるまでそれを出す
      let disp: Uint8Array = sim.state;
      if (fixOn) {
        if (fix && !statesEqual(fix.from, sim.state)) fix = null;
        const sfs = raw[i].sight?.faces.filter((f) => !f.held) ?? [];
        const cur = fix ? fix.state : sim.state;
        const c = contra(cur, sfs);
        if (c.bad >= 2) fixStreak++;
        else if (c.n > 0) fixStreak = 0;
        if (fixStreak >= fixN) {
          const found = new Map<string, Uint8Array>();
          const tryState = (x: Uint8Array) => {
            const cc = contra(x, sfs);
            if (cc.bad === 0 && cc.n >= 4) found.set(x.join(""), x);
          };
          for (let mv = 0; mv < 18; mv++) tryState(Uint8Array.from(applyMove(cur, mv)));
          if (!found.size && fixDepth >= 2)
            for (let a = 0; a < 18; a++) {
              const x1 = Uint8Array.from(applyMove(cur, a));
              for (let b = 0; b < 18; b++) if (moveFace(a) !== moveFace(b)) tryState(Uint8Array.from(applyMove(x1, b)));
            }
          if (found.size === 1) {
            fix = { from: Uint8Array.from(sim.state), state: [...found.values()][0] };
            fixStreak = 0;
            fixCount++;
          } else fixAmb += found.size > 1 ? 1 : 0;
        }
        if (fix) disp = fix.state;
      }
      if (r.faces.some((f) => f.valid.some(Boolean))) lastFaceT = r.t;
      if (pose[i] >= 0) lastPose = pose[i];
      if (progress && r.faces.length) {
        const labels = engine.labelsOf(r);
        const o = engine.frameOrient(r, labels);
        if (dispO < 0 || o === dispO) dispO = o;
        else {
          pendN = o === pendO ? pendN + 1 : 1;
          pendO = o;
          if (pendN >= 2) dispO = o;
        }
        progress.see(r.t, dispO, r.faces.map((f, k) => ({ slot: f.slot, labels: labels[k] })));
      }
      const pStage = progress ? progress.stage(r.t, disp) : undefined;
      const key = `${engine.base?.n ?? 0}/${engine.view?.n ?? 0}`;
      if (key !== snapKey) {
        if (snapKey) lastSnapT = r.t;
        snapKey = key;
      }
      if (engine.recoveries !== lastRecov) {
        lastRecov = engine.recoveries;
        lastRecovT = r.t;
      }
      if (r.t < s0 || r.t > s1) continue;
      const dt = (readings[i + 1]?.t ?? r.t) - r.t;
      const best = engine.decoder.best();
      const shown: Uint8Array = Uint8Array.from(engine.live ? engine.live.display() : (engine.view?.state ?? best.state));
      const cand = candidates(tr, r.t, LAG);
      const tOk = cand.some((j) => statesEqual(tr.S[j], shown));
      const dOk = cand.some((j) => statesEqual(tr.S[j], disp));
      const suspect = tr.suspect.some(([a, b]) => r.t >= a && r.t <= b);
      T.counted += dt;
      D.counted += dt;
      if (tOk) T.ok += dt;
      if (dOk) D.ok += dt;
      if (!tOk && dOk) dOnlyOk += dt;
      let seqK = "";
      let readK = "読みなし";
      if (seq) {
        // LM_SEQ: 3D の外れを段階と形で分ける（本当の状態に 1 手足すと同じ: 最後の層の面なら「最後の層の向きだけ」）
        const ph = PHASE[Math.min(5, truthReached[cand[cand.length - 1]])] ?? "?";
        let k = "合う";
        if (!dOk) {
          k = "ほか";
          // 1 秒までの遅れ（t − 1000ms〜t − 300ms に回し終えた手の前の状態）か、先に出た（まだ回し始めていない手の後の状態。1 手まで）
          const late = candidates(tr, r.t, 1000).filter((j) => !cand.includes(j));
          if (late.some((j) => statesEqual(tr.S[j], disp))) k = "遅れ(1 秒まで)";
          const jn = cand[cand.length - 1] + 1;
          if (k === "ほか" && jn < tr.S.length && statesEqual(tr.S[jn], disp)) k = "先に出た";
          for (const j of cand)
            for (let mv = 0; mv < 18 && k === "ほか"; mv++)
              if (statesEqual(applyMove(tr.S[j], mv), disp)) k = moveFace(mv) === OPP[crossF] ? "最後の層の向きだけ" : "1 手違い";
          // キューブ全体を回した状態（+ 最後の層の向き）と同じ: 持ち替えと面を回したのの取り違え
          for (const j of cand)
            for (let q = 1; q < 24 && k === "ほか"; q++) {
              let x: Uint8Array = rotateBy(tr.S[j], WHOLE[q]);
              for (let a = 0; a < 4 && k === "ほか"; a++) {
                if (statesEqual(x, disp)) k = `全体を回した${a ? "+最後の層" : ""}`;
                x = applyMove(x, OPP[crossF] * 3);
              }
            }
          if (k === "ほか") {
            // 違うマスの数（一番近い本当の状態と）
            let dmin = 54;
            for (const j of cand) {
              let d = 0;
              for (let f = 0; f < 54; f++) if (tr.S[j][f] !== disp[f]) d++;
              dmin = Math.min(dmin, d);
            }
            k = dmin <= 12 ? "ほか(違うマス 12 以下)" : dmin <= 24 ? "ほか(13〜24)" : "ほか(25 以上)";
          }
        }
        add(seqMiss, `${ph}:${k}`, dt);
        seqK = `${ph}:${k}`;
        // 直接読めた ID と食い違う数（本当の状態・3D の状態それぞれ一番合う姿勢で）: 正解の方が怪しくないか
        const sfs = raw[i].sight?.faces.filter((f) => !f.held) ?? [];
        if (!dOk && sfs.length) {
          const bad = (P: Uint8Array) => {
            let best = Infinity;
            for (let o = 0; o < 24; o++) {
              let b = 0;
              for (const f of sfs) f.ids.forEach((id, c) => (id >= 0 && f.rot[c] >= 0 && P[VIEW[(o * 6 + f.slot) * 9 + c]] !== id ? b++ : 0));
              best = Math.min(best, b);
            }
            return best;
          };
          const bt = Math.min(...cand.map((j) => bad(tr.P[j])));
          const bs = bad(Uint8Array.from(stickerIds(disp)));
          readK = bt === 0 && bs > 0 ? "読みと食い違う" : bs === 0 && bt > 0 ? "正解が読みと食い違う" : bt === 0 ? "読みでは分からない" : "どちらも食い違う";
          add(seqRead, `${ph}:${bt === 0 && bs > 0 ? "読みは本当の方に合う" : bs === 0 && bt > 0 ? "読みは 3D の方に合う" : bt === 0 ? "どちらも合う" : bt < bs ? "本当の方が近い" : bs < bt ? "3D の方が近い" : "同じだけ違う"}`, dt);
        }
      }
      const camOk = gauge?.frame({
          t: r.t,
          dt,
          shown: disp,
          truePose: lastPose,
          camSlots: pose[i] >= 0 ? (raw[i].sight ? raw[i].sight!.faces.filter((f) => !f.held).map((f) => f.slot) : raw[i].faces.map((f) => f.slot)) : [],
          truth: cand.map((j) => tr.S[j]),
          truthReached: cand.map((j) => truthReached[j]),
          stage: pStage,
          solving: switched >= 0,
        });
      if (seq && camOk !== undefined && camOk !== null) {
        add(seqCam, `${seqK}:${camOk ? "映る面は合う" : "映る面も違う"}`, dt);
        if (!camOk) add(seqCam, `読み:${readK}:${seqK}:映る面も違う`, dt);
      }
      if (!oracle && !tOk && pose[i] >= 0 && raw[i].sight) {
        // 追跡が出した状態と直接読めた ID（同じ姿勢で）
        const sp = stickerIds(shown);
        for (const sf of raw[i].sight!.faces)
          sf.ids.forEach((id, c) => {
            if (id < 0 || sf.rot[c] < 0) return;
            agree.shown[0]++;
            if (sp[VIEW[(pose[i] * 6 + sf.slot) * 9 + c]] === id) agree.shown[1]++;
          });
      }
      if (engine.live?.lastFrame && engine.live.lastFrame.t === r.t && pose[i] >= 0) {
        // 推定の面の置き方（mode 0 = センターと接し方、1 = センター 1 つ（仮説の向きで）、2 = センターなし（続き））が正解の姿勢と同じか（直接読めたマスの数で）
        const fr = engine.live.lastFrame;
        const rs = engine.live.hyps[0].rs;
        fr.groups.forEach((g, gi) => {
          const rr = g.mode === 0 ? 0 : (rs?.[gi] ?? -1);
          if (g.mode === 1) {
            // センター 1 つの面: 正しい置き方 r と、続きの既定（prior 0）・仮説の選んだ置き方
            const k0 = g.faces.findIndex((f) => f.ids[4] >= 0);
            const f0 = g.faces[k0];
            const tf = SLOT_FACE[(pose[i] * 6 + f0.slot) * 2];
            const tr0 = SLOT_FACE[(pose[i] * 6 + f0.slot) * 2 + 1];
            let rt = -1;
            for (let q = 0; q < 4; q++) if (g.placed[q]?.[k0]?.face === tf && g.placed[q]?.[k0]?.r === tr0) rt = q;
            const valid = [0, 1, 2, 3].filter((q) => g.placed[q]);
            const flat = valid.every((q) => g.prior[q] === 0);
            const pr = flat ? "既定なし" : rt >= 0 && g.prior[rt] === 0 ? "既定が正しい" : "既定が違う";
            const ch = rt < 0 ? "正解なし" : rr === rt ? "選んだのが正しい" : "選んだのが違う";
            add(priorTally, `${tOk ? "合" : "外"}:${pr}:${ch}`, dt);
            // 同じ面を前に 1 面で見たとき（600ms 以内）からの、正解の置き方の変化（キューブをその面の軸のまわりに回した）と面を回した量
            if (rt >= 0 && switched >= 0) {
              const j = stateAt(tr, r.t);
              const prev = oneSeen[tf];
              const ang = angChain[tf];
              if (prev && r.t - prev.t <= 600) {
                const rot = (g.placed[rt]![k0]!.r - prev.r + 4) & 3;
                const turn = (tr.turns[j][tf] - prev.turn + 4) & 3;
                // 外枠が画像の上で回った量（前のフレームから続けて追えたときだけ）
                const da = ang && prev.ang && ang.id === prev.ang.id ? Math.abs(ang.cum - prev.ang.cum) : -1;
                const dk = da < 0 ? "外枠を追えない" : da < 30 ? "外枠 30° 未満" : da < 60 ? "外枠 30〜60°" : "外枠 60° 以上";
                // マーカーの画像の上の向きの変わり方（liveState の rotBits と同じ物差し）と、正解の面を回した量
                const md = (Math.atan2(f0.quad[3] - f0.quad[1], f0.quad[2] - f0.quad[0]) * 180) / Math.PI + 90 * f0.rot[4];
                if (prev.md !== undefined) {
                  const dd = ((((md - prev.md) % 360) + 540) % 360 + 360) % 360 - 180;
                  const q = (Math.round(dd / 90) + 4) & 3;
                  add(markEvents, `マーカー ${q}・正解の面 ${turn}`, 1);
                }
                if (rot || turn) add(oneEvents, `${dk}:${rot ? "回した" : "回さない"}・${turn ? "面を回した" : "面はそのまま"}`, 1);
                else add(oneEvents, "変わらない", 1);
              }
              // 推定の選んだ置き方の変化と正解の変化（同じ面を前に 1 面で見たときから）
              const er = rr >= 0 ? g.placed[rr]![k0]!.r : -1;
              const ep = estSeen[tf];
              if (ep && prev && r.t - ep.t <= 600 && er >= 0 && ep.r >= 0) {
                const tRot = (g.placed[rt]![k0]!.r - prev.r + 4) & 3;
                const eRot = (er - ep.r + 4) & 3;
                const tTurn = (tr.turns[j][tf] - prev.turn + 4) & 3;
                const da2 = ang && prev.ang && ang.id === prev.ang.id ? Math.abs(ang.cum - prev.ang.cum) : -1;
                const md2 = (Math.atan2(f0.quad[3] - f0.quad[1], f0.quad[2] - f0.quad[0]) * 180) / Math.PI + 90 * f0.rot[4];
                const q2 = prev.md === undefined ? -1 : (Math.round((((((md2 - prev.md) % 360) + 540) % 360 + 360) % 360 - 180) / 90) + 4) & 3;
                if (tRot || eRot) add(estEvents, `${da2 < 0 ? "追えない" : da2 < 30 ? "30° 未満" : "30° 以上"}:マーカー ${q2}:正解 ${tRot ? "回した" : "回さない"}${tTurn ? "・面を回した" : ""} / 推定 ${eRot ? (eRot === tRot ? "同じだけ回した" : "回した") : "回さない"}`, 1);
              }
              estSeen[tf] = { t: r.t, r: er };
              oneSeen[tf] = { t: r.t, r: g.placed[rt]![k0]!.r, turn: tr.turns[j][tf], ang: ang ? { ...ang } : null, md: (Math.atan2(f0.quad[3] - f0.quad[1], f0.quad[2] - f0.quad[0]) * 180) / Math.PI + 90 * f0.rot[4] };
            }
          }
          g.faces.forEach((f, k) => {
            const n = f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0).length;
            const pl = rr >= 0 ? g.placed[rr]?.[k] : null;
            const key = `${tOk ? "ok" : "miss"}:m${g.mode}${f.held ? "h" : ""}`;
            const tf = SLOT_FACE[(pose[i] * 6 + f.slot) * 2];
            const tr0 = SLOT_FACE[(pose[i] * 6 + f.slot) * 2 + 1];
            const v = (placeTally[key] ??= [0, 0, 0]);
            if (!pl) v[2] += n;
            else if (pl.face === tf && pl.r === tr0) v[0] += n;
            else v[1] += n;
          });
        });
      }
      if (!tOk && engine.live?.lastFrame && engine.live.lastFrame.t === r.t) {
        // 置き方の決まった面（センターと接し方: mode 0）の読みだけで、正解と出した状態のどちらが合うか（正解の方が怪しい外れを分ける）
        const fr = engine.live.lastFrame;
        const atT = hypOf(tr.S[stateAt(tr, r.t)]);
        const atS = hypOf(shown);
        let tA = 0;
        let tM = 0;
        let sA = 0;
        let sM = 0;
        for (const g of fr.groups) {
          if (g.mode !== 0 || g.faces.length < 2) continue;
          for (let j = g.from; j < g.to; j++) {
            const y = fr.ys[j * 4];
            if (y < 0) continue;
            if (atT[fr.piece[j]] & (1 << y)) tA++;
            else tM++;
            if (atS[fr.piece[j]] & (1 << y)) sA++;
            else sM++;
          }
        }
        if (tA + tM >= 3) add(sure2, tM > tA && sA > sM ? "正解が食い違い出した状態が合う" : tM > tA ? "どちらも食い違う" : sM > sA ? "出した状態が食い違う" : "どちらも合う", dt);
        else add(sure2, "2 面の読みなし", dt);
      }
      if (engine.live?.lastFrame && engine.live.lastFrame.t === r.t) {
        // 推定の置き方（センターと接し方。センター 1 つの面は 4 通りのいちばん合う置き方）で、出した状態・正解と読みが合う数
        const g = tOk ? agree.pOk : agree.pMiss;
        const a = readAgreement(engine.live.lastFrame, shown);
        const b = readAgreement(engine.live.lastFrame, tr.S[stateAt(tr, r.t)]);
        g[0] += a.agree;
        g[1] += a.miss;
        g[2] += b.agree;
        g[3] += b.miss;
      }
      if (!oracle) {
        const g = tOk ? agree.ok : agree.miss;
        g[0] += frameCheck[i][0];
        g[1] += frameCheck[i][1];
      }
      // 場面
      const nFaces = r.faces.filter((f) => (f.ids ?? []).filter((x) => x >= 0).length >= 3).length;
      const sceneTags: string[] = [nFaces === 0 ? "面0" : nFaces === 1 ? "面1" : "面2+"];
      const near = tr.moves.filter((m) => m.end >= r.t - 500 && m.start <= r.t + 500).length;
      if (near >= 3) sceneTags.push("速い");
      if (tr.moves.some((m) => m.start <= r.t && m.end >= r.t)) sceneTags.push("回している");
      {
        // 持ち替え: 前（400〜100ms 前）と後（100〜400ms 後）でいちばん多い姿勢が違う
        const most = (a: number, b: number) => {
          const v = new Map<number, number>();
          for (let k = i; k >= 0 && readings[k].t >= r.t + a; k--) if (readings[k].t <= r.t + b && pose[k] >= 0) v.set(pose[k], (v.get(pose[k]) ?? 0) + 1);
          for (let k = i + 1; k < readings.length && readings[k].t <= r.t + b; k++) if (readings[k].t >= r.t + a && pose[k] >= 0) v.set(pose[k], (v.get(pose[k]) ?? 0) + 1);
          let o = -1;
          let n = 0;
          for (const [k, x] of v) if (x > n) [o, n] = [k, x];
          return o;
        };
        const ob = most(-400, -100);
        const oa = most(100, 400);
        if (ob >= 0 && oa >= 0 && ob !== oa) sceneTags.push("持ち替え");
      }
      for (const g of sceneTags) add(tagAll, g, dt);
      {
        // 見え方の種類（推定の置き方で。前のフレームに頼らない）: 2 面以上（接して置き方が決まる）・1 面（+ 隣の 1 列）・面なし
        const lf = r.sight?.faces.length ? liveFrame(r.sight) : null;
        const two = !!lf?.groups.some((g) => g.mode === 0 && g.faces.filter((f) => !f.held).length >= 2);
        const direct = (f: SightFace) => f.ids.some((x, c) => x >= 0 && f.rot[c] >= 0);
        const main = (r.sight?.faces ?? []).filter((f) => !f.held && direct(f)).length;
        const held = (r.sight?.faces ?? []).some((f) => f.held && direct(f));
        // センター 1 つの面に接した面（センターなし）がある = 置き方は 4 通りのまま、隣の面の読みで見分けられる見え方
        const nb = !!lf?.groups.some((g) => g.mode === 1 && g.faces.filter((f) => !f.held).length >= 2);
        const vk = two ? "2 面以上" : nb ? "1 面 + 隣の面" : main >= 2 ? "2 面（センターなし）" : main ? (held ? "1 面 + 隣の列" : "1 面") : "面なし";
        if (process.env.LM_TRACE && engine.live) {
          const [ta, tb] = process.env.LM_TRACE.split(",").map((x) => Number(x) * 1000);
          if (r.t >= ta && r.t <= tb) {
            const lv = engine.live;
            const mv = lv.moves().slice(-4).map((m) => `${MOVE_NAMES[m.move]}@${(m.t / 1000).toFixed(2)}`).join(" ");
            const solvedNow = lv.display().every((c: number, q: number) => c === Math.floor(q / 9));
            console.log(`  TRACE ${(r.t / 1000).toFixed(3)} ${vk} 3D ${dOk ? "合" : "外"} 正解 ${stateAt(tr, r.t)}/${tr.moves.length} 仮説 ${lv.hyps.length} 揃い ${solvedNow ? 1 : 0} | ${mv}`);
          }
        }
        if (gainOn && switched >= 0) {
          // 写っているのに使えていない面: 置き方が決まらないフレームを、どの読みに「カメラを向いた面 F の層の外」のステッカーがあるかで分ける
          const rw = raw[i];
          const j = stateAt(tr, r.t);
          const loc = locOf(tr.P[j]);
          const turning = tr.moves.some((m) => m.start - 50 <= r.t && m.end + 50 >= r.t);
          const lf2 = rw.sight?.faces.length ? liveFrame(rw.sight) : null;
          const sure = !!lf2?.groups.some((g) => g.mode === 0 && g.faces.filter((f) => !f.held).length >= 2);
          const main = rw.sight ? centerFaceOf(rw.sight.faces) : null;
          let F = main ? Math.floor(main.ids[4] / 9) : -1;
          let o = pose[i];
          const det = rdet.get(r.t) ?? rdet.get(nearestR(r.t)) ?? [];
          if (o < 0 && det.length) o = -1;
          if (F < 0 && o >= 0) F = SLOT_FACE2[(o * 6 + 2) * 2];
          // F が分からない（ライブの読みがない）ときは、精密解析の検出のうち一番多く読めた面を F にする
          if (F < 0 && det.length) {
            const cnt = [0, 0, 0, 0, 0, 0];
            for (const id of det) if (loc[id] >= 0) cnt[Math.floor(loc[id] / 9)]++;
            const mx = Math.max(...cnt);
            if (mx >= 3) F = cnt.indexOf(mx);
          }
          const outF = (id: number) => F >= 0 && loc[id] >= 0 && !inLayer(loc[id], F);
          const adjC = (id: number) => F >= 0 && id % 9 === 4 && Math.floor(id / 9) !== F && Math.floor(id / 9) !== OPP[F];
          const liveAll = (rw.sight?.faces ?? []).flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0));
          const grpIds = (rw.sight?.faces ?? []).filter((f) => !f.held && f !== main).flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0));
          const heldIds = (rw.sight?.faces ?? []).filter((f) => f.held).flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0));
          const unsl = (rw.unslotted?.faces ?? []).flatMap((f) => f.ids.filter((x, c) => x >= 0 && f.rot[c] >= 0));
          const liveSet = new Set(liveAll);
          const detNew = det.filter((x) => !liveSet.has(x));
          const nOut = (xs: number[]) => xs.filter(outF).length;
          let kind: string;
          if (sure) kind = "0 置き方が決まる（2 面）";
          else if (!main && !liveAll.length) kind = det.length >= 3 ? (nOut(det) >= 2 ? "6a 面なし: 検出に F の層の外 2 枚以上" : "6b 面なし: 検出は F の層だけ") : det.length ? "6c 面なし: 検出 1〜2 枚" : "6d 面なし: 検出もない";
          else if (!main) kind = "5 センターのある面がない";
          else if (detNew.some(adjC)) kind = "1 検出に隣のセンター（読みにない）";
          else if (nOut(grpIds) >= 1) kind = nOut(grpIds) >= 2 ? "2a 隣の面に層の外 2 枚以上（推定に入っている）" : "2b 隣の面に層の外 1 枚（推定に入っている）";
          else if (nOut(heldIds) >= 1) kind = "3 1 列の面に層の外（捨てている）";
          else if (nOut(unsl) >= 1) kind = "3u スロットなしの面に層の外（捨てている）";
          else if (nOut(detNew) >= 1) kind = nOut(detNew) >= 2 ? "4a 検出だけに層の外 2 枚以上" : "4b 検出だけに層の外 1 枚";
          else if (grpIds.length + heldIds.length + detNew.length) kind = "5a 隣は F の層だけ（見分けに使えない）";
          else kind = "5b F の面だけ";
          const gs = (gain[kind] ??= { t: 0, miss3d: 0, turning: 0 });
          gs.t += dt;
          if (!dOk) gs.miss3d += dt;
          if (turning) gs.turning += dt;
          gainT += dt;
        }
        const vs = (viewStat[vk] ??= { t: 0, miss3d: 0, missT: 0, edge: [], cos: [], cy: [], cx: [], out: 0, n: 0 });
        vs.t += dt;
        if (!dOk) vs.miss3d += dt;
        if (!tOk) vs.missT += dt;
        if (r.sight?.faces.length) {
          const vm = viewMetrics(r.sight, 1280, 720);
          if (vm.faces) {
            vs.edge.push(vm.faceEdge);
            vs.cos.push(vm.frontCos);
            vs.cy.push(vm.cy);
            vs.cx.push(vm.cx);
            if (vm.edge) vs.out++;
            vs.n++;
          }
        }
        const one = vk !== "2 面以上";
        if (one) {
          if (!oneRun) oneRun = { a: r.t, b: r.t };
          oneRun.b = r.t + dt;
        } else if (oneRun) {
          oneRuns.push(oneRun.b - oneRun.a);
          oneRun = null;
        }
      }
      // 外れの原因
      let tCls = "";
      if (!tOk) {
        const lost = engine.decoder.status !== "tracking" || r.t - lastFaceT >= 250;
        const snapped = !!engine.view || r.t - lastSnapT < 1000;
        let hypCls: string;
        const cs = cand.map((j) => tr.S[j]);
        if (engine.live) {
          const masks = cs.map((s) => hypOf(s));
          const contains = (h: { mask: Uint32Array }) => masks.some((m) => m.every((x, k) => (x & h.mask[k]) !== 0));
          hypCls = contains(engine.live.hyps[0]) ? "e1" : engine.live.hyps.some(contains) ? "e2" : "e3";
        } else {
          hypCls = engine.decoder.hypotheses().some((h) => cs.some((s) => statesEqual(s, h.state))) ? "a1" : "a2";
          if (cs.some((s) => statesEqual(s, best.state))) hypCls = "a0"; // 一番の仮説は合っている（view で別の状態を出した）
        }
        if (lost) add(flags, "c", dt);
        if (snapped) add(flags, "d", dt);
        if (r.t - lastRecovT < 1000) add(flags, "復帰1秒", dt);
        add(flags, hypCls, dt);
        tCls = suspect ? "怪しい" : lost ? "c" : snapped ? "d" : hypCls;
        add(cls, tCls, dt);
        if (suspect) suspectT += dt;
        else for (const g of sceneTags) add(tags, g, dt);
      }
      if (!dOk) add(clsD, tOk ? (suspect ? "怪しい" : "b") : tCls, dt);
      // 外れの続いた区間（3D の物差し）
      if (!dOk) {
        if (!run) run = { a: r.t, b: r.t, c: {} };
        run.b = r.t + dt;
        add(run.c, tOk ? "b" : tCls, dt);
        for (const g of sceneTags) add(run.c, `#${g}`, dt);
      } else if (run) {
        runs.push(run);
        run = null;
      }
    }
    if (run) runs.push(run);
    // 3D の外れの長い区間（0.5 秒以上）
    const longRuns = runs.map((x) => x.b - x.a).filter((x) => x >= 500);
    const longSum = { n: longRuns.length, total: longRuns.reduce((a, b) => a + b, 0), max: Math.max(0, ...longRuns) };
    const pct = (x: number, n: number) => `${((x / Math.max(1, n)) * 100).toFixed(1)}%`;
    const sec = (x: number) => `${(x / 1000).toFixed(2)}s`;
    const fmt = (o: Record<string, number>, n: number) =>
      Object.entries(o)
        .sort((x, y) => y[1] - x[1])
        .map(([k, v]) => `${k} ${sec(v)}（${pct(v, n)}）`)
        .join("・");
    const tMiss = T.counted - T.ok;
    const dMiss = D.counted - D.ok;
    console.log(`=== ${name}${oracle ? ` 正解の読み ${oracle}` : ""}`);
    console.log(`読みの正解の確かめ: ID ${pct(check.idOk, check.ids)}（${check.ids}）・向き ${pct(check.rotOk, check.rots)}・センターの向き ${pct(calibOk, centerObs.length)}（符号 ${calib.sign}・最初 ${calib.phi0.join("")}）`);
    console.log(`数えた ${sec(T.counted)}・推定に切り替え ${(switched / 1000).toFixed(2)}s・ソルブ ${(s0 / 1000).toFixed(2)}〜${(s1 / 1000).toFixed(2)}s・正解の推定の手 ${tr.moves.filter((m) => m.inferred).length}/${tr.moves.length}`);
    if (!oracle) console.log(`直接読めた ID が正解と同じ: 追跡の外れのフレーム ${pct(agree.miss[1], agree.miss[0])}（${agree.miss[0]}）・合っているフレーム ${pct(agree.ok[1], agree.ok[0])}（${agree.ok[0]}）・追跡の外れのフレームで追跡の状態と同じ ${pct(agree.shown[1], agree.shown[0])}`);
    console.log(`推定の置き方の読み（合う/食い違う）: 追跡の外れ 出した状態 ${agree.pMiss[0]}/${agree.pMiss[1]}・正解 ${agree.pMiss[2]}/${agree.pMiss[3]} | 合っている 出した状態 ${agree.pOk[0]}/${agree.pOk[1]}・正解 ${agree.pOk[2]}/${agree.pOk[3]}`);
    console.log(`推定の面の置き方（直接読めたマス 正しい/違う/置かない）: ${Object.entries(placeTally).sort().map(([k, v]) => `${k} ${v.join("/")}`).join("・")}`);
    console.log(`センター 1 つの面の置き方（続きの既定・仮説が選んだ置き方。時間）: ${Object.entries(priorTally).sort().map(([k, v]) => `${k} ${sec(v)}`).join("・")}`);
    console.log(`1 面で見た同じ面の、前のフレームからの正解の変化（キューブをその面の軸のまわりに回した・その面を回した）: ${Object.entries(oneEvents).sort().map(([k, v]) => `${k} ${v}`).join("・")}`);
    console.log(`1 面で見た同じ面の、マーカーの回った量と正解の面を回した量: ${Object.entries(markEvents).sort().map(([k, v]) => `${k} ${v}`).join("・")}`);
    console.log(`1 面で見た同じ面の置き方の変化（正解 / 推定）: ${Object.entries(estEvents).sort().map(([k, v]) => `${k} ${v}`).join("・")}`);
    console.log(`推定の外れ（読みのあるフレーム）を 2 面以上の置き方の決まった読みで: ${fmt(sure2, T.counted)}`);
    console.log(`追跡の一致 ${pct(T.ok, T.counted)}・3D の一致 ${pct(D.ok, D.counted)}（追跡は外れ 3D は合う ${sec(dOnlyOk)}）`);
    console.log(`追跡の外れ ${sec(tMiss)}: ${fmt(cls, T.counted)}`);
    console.log(`  重なり: ${fmt(flags, T.counted)}`);
    console.log(`  場面（怪しい以外の外れ ${sec(tMiss - suspectT)}）: ${fmt(tags, tMiss - suspectT)}`);
    console.log(`  場面（数えた全部）: ${fmt(tagAll, T.counted)}`);
    console.log(`3D の外れ ${sec(dMiss)}: ${fmt(clsD, D.counted)}`);
    const ss = [...solveMs].sort((x, y) => x - y);
    const frameT = { mean: solveMs.reduce((x, y) => x + y, 0) / Math.max(1, solveMs.length), p99: ss[Math.floor(ss.length * 0.99)] ?? 0, max: ss[ss.length - 1] ?? 0, over3: ss.filter((x) => x > 3).length / Math.max(1, ss.length) };
    console.log(`推定に切り替えた後の追跡の 1 フレーム: 平均 ${frameT.mean.toFixed(2)}ms・99% ${frameT.p99.toFixed(1)}ms・最大 ${frameT.max.toFixed(1)}ms・3ms 超 ${(frameT.over3 * 100).toFixed(2)}%${engine.live ? `・作り直し（案 1）${engine.live.stats.resync}` : ""}・並べた（案 2）今までの追跡を出したフレーム ${engine.mixStats.decFrames}/${engine.mixStats.frames}・切り替え ${engine.mixSwitches}・並べた分の時間 ${engine.mixStats.ms.toFixed(0)}ms`);
    if (oneRun) oneRuns.push(oneRun.b - oneRun.a);
    const md = (xs: number[]) => (xs.length ? [...xs].sort((x, y) => x - y)[xs.length >> 1] : Number.NaN);
    const views = Object.fromEntries(
      Object.entries(viewStat).map(([k, v]) => [k, { t: v.t, miss3d: v.miss3d, missT: v.missT, edge: md(v.edge), cos: md(v.cos), cy: md(v.cy), cx: md(v.cx), out: v.out / Math.max(1, v.n) }]),
    );
    console.log(
      `見え方（数えた時間に対する割合・その間の 3D の外れ・面の辺・正面の縮み・上下の位置・端にかかる）: ${Object.entries(views)
        .map(([k, v]) => `${k} ${pct(v.t, T.counted)}（3D の外れ ${pct(v.miss3d, v.t)}・辺 ${v.edge.toFixed(0)}px・縮み ${v.cos.toFixed(2)}・上下 ${v.cy.toFixed(2)}・左右 ${v.cx.toFixed(2)}・端 ${(v.out * 100).toFixed(0)}%）`)
        .join("・")}`,
    );
    if (gainOn)
      console.log(
        `使えていない面（ソルブ中 ${sec(gainT)}。時間の割合・その間の 3D の外れ・回している途中の割合）: ${Object.entries(gain)
          .sort()
          .map(([k, v]) => `${k} ${pct(v.t, gainT)}（外れ ${pct(v.miss3d, v.t)}・回す ${pct(v.turning, v.t)}）`)
          .join("・")}`,
      );
    if (gainModes.size) console.log(`足した隣の面（${[...gainModes].join(",")}）: ${gainAdded.frames} フレーム・${gainAdded.faces} 面・${gainAdded.ids} 枚・センターを入れた ${gainAdded.self} フレーム`);
    const longOne = oneRuns.filter((x) => x >= 500);
    console.log(`2 面以上の読みのない間: 0.5 秒以上 ${longOne.length} 回・計 ${sec(longOne.reduce((a, b) => a + b, 0))}・最長 ${sec(Math.max(0, ...oneRuns))}`);
    console.log(`3D の外れの 0.5 秒以上の区間: ${longSum.n} 回・計 ${sec(longSum.total)}・最長 ${sec(longSum.max)}`);
    if (process.env.LM_DUMP)
      for (const x of runs.filter((x) => x.b - x.a >= 300))
        console.log(
          `  RUN ${(x.a / 1000).toFixed(2)}〜${(x.b / 1000).toFixed(2)}s ${Object.entries(x.c)
            .sort((p, q) => q[1] - p[1])
            .map(([k, v]) => `${k} ${(v / 1000).toFixed(2)}`)
            .join(" ")} | 正解 ${tr.moves
            .filter((m) => m.end >= x.a - 300 && m.start <= x.b)
            .map((m) => `${MOVE_NAMES[m.move]}${m.inferred ? "?" : ""}@${(m.start / 1000).toFixed(2)}`)
            .join(" ")}`,
        );

    // 正解の手を 3D の見せ方に渡す（見せ方の上限）
    const truthShow: Record<string, string> = {};
    if (process.env.LM_TRUTHSHOW)
      for (const seen of [true, false])
        for (const delay of [0, 150, 300]) {
          const sh = new LiveShow();
          const sm = new SimScene(st0);
          const acc = { ok: 0, n: 0 };
          let lastN = -1;
          for (let i = 0; i < raw.length; i++) {
            const t = raw[i].t;
            sm.advance(t);
            const arrived = tr.moves.filter((m) => m.end + delay <= t);
            if (arrived.length !== lastN || sh.held) {
              lastN = arrived.length;
              sh.apply(sm, { epoch: 1, setupMoves: [], moves: arrived.map((m) => m.move), moveSeen: arrived.map(() => seen), base: { n: 0, at: 0, state: st0 }, view: null });
            }
            sm.advance(t);
            if (t < s0 || t > s1) continue;
            const dt = (raw[i + 1]?.t ?? t) - t;
            acc.n += dt;
            if (candidates(tr, t, LAG).some((j) => statesEqual(tr.S[j], sm.state))) acc.ok += dt;
          }
          truthShow[`${seen ? "回す" : "塗る"}${delay}`] = pct(acc.ok, acc.n);
        }
    if (process.env.LM_TRUTHSHOW) console.log(`正解の手を 3D に: ${Object.entries(truthShow).map(([k, v]) => `${k}ms ${v}`).join("・")}`);
    const gaugeSum = gauge ? gauge.summary(truthStageTimes(tr.S, tr.moves.map((m) => m.end), crossF)) : null;
    if (gaugeSum) {
      const ds = gaugeSum.delays.map((d, k) => (d === null ? null : `${STAGES[k]} ${(d / 1000).toFixed(2)}s`)).filter(Boolean);
      console.log(`対戦向けの物差し（3D。%）: 全部 ${gaugeSum.full}・映る面 ${gaugeSum.cam}（全部の外れの間 ${gaugeSum.camWhenMiss}・状態のまま ${gaugeSum.camState}・マス ${gaugeSum.camCells}。面の映る時間 ${gaugeSum.camShare}）・正面 ${gaugeSum.eyeF}・手前の 3 面 ${gaugeSum.eye3}・到達段階 ${gaugeSum.reached}（±1 ${gaugeSum.reached1}・先走り ${gaugeSum.ahead}）・その時点の段階 ${gaugeSum.stage}（±1 ${gaugeSum.stage1}）・ピースの差 2 以内 ${gaugeSum.pieces2}（平均の差 ${gaugeSum.pieceDiff}）・クロスの面 ${crossF}`);
      console.log(`節目の遅れ（本当に届いた → 3D が届いた）: ${ds.join("・")}`);
      if (process.env.LM_GAUGE === "2") console.log(gauge!.changes.join("\n"));
    }
    let seqSum: ReturnType<LiveSeq["summary"]> | null = null;
    if (seq) {
      const moved = tr.moves.map((_, j) => {
        const set = new Set<number>();
        for (let p = 0; p < 54; p++) if (tr.P[j][p] !== tr.P[j + 1][p]) set.add(tr.P[j][p]);
        return set;
      });
      const frames = raw.map((x) => ({ t: x.t, ids: (x.sight?.faces ?? []).flatMap((f) => f.ids.filter((id, c) => id >= 0 && f.rot[c] >= 0)) }));
      const vis = visibleMoves(tr.moves, moved, frames);
      seqSum = seq.summary(tr.moves, vis, tr.moves[0]?.start ?? 0, phaseOfT);
      const q = seqSum;
      console.log(
        `手順: 本当 ${q.truth} 手（見えていた ${q.nVis}）・ライブ ${q.live} 手（開始前 ${q.before}）・合う ${q.match}（見えていた手 ${q.matchVis}/${q.nVis}）・量違い ${q.amount}・抜け ${q.missing}（見えていた手 ${q.missingVis}）・余分 ${q.extra}・出るまで 中央 ${q.lagMed}ms・書き換え ${q.rewrites}・量の更新 ${q.amountUpdates}`,
      );
      if (process.env.LM_SEQ === "2") console.log(`  ${q.ops}`);
      if (liveFix) console.log(`本体の表示の手当て: ${liveFix.count} 回`);
      if (fixOn) console.log(`表示の手当て: ${fixCount} 回（決まらず ${fixAmb}）`);
      console.log(`手順の段階ごと: ${JSON.stringify(q.byPhase)}`);
      console.log(`3D の段階と外れ方（秒）: ${Object.entries(seqMiss).map(([k, v]) => `${k} ${(v / 1000).toFixed(2)}`).join("・")}`);
    }
    if (process.env.LM_OUT)
      appendFileSync(
        process.env.LM_OUT,
        `${JSON.stringify({ name, oracle, old: !!process.env.LM_OLD, counted: T.counted, track: T.ok / Math.max(1, T.counted), shown3d: D.ok / Math.max(1, D.counted), cls, clsD, flags, tags, tagAll, truthShow, check, agree, placeTally, priorTally, oneEvents, estEvents, sure2, views, gain, gainT, gainModes: [...gainModes], gainAdded, oneRuns: { n: longOne.length, total: longOne.reduce((a, b) => a + b, 0), max: Math.max(0, ...oneRuns) }, longRuns: longSum, frameT, pieces: process.env.LM_PIECES ?? "", engineOver: process.env.LM_ENGINE ?? "", mix: { ...engine.mixStats, switches: engine.mixSwitches }, resync: engine.live?.stats.resync ?? null, calib: { ok: calibOk, n: centerObs.length }, inferred: tr.moves.filter((m) => m.inferred).length, moves: tr.moves.length, gauge: gaugeSum, seq: seqSum ? { ...seqSum, lags: undefined, miss: seqMiss, cam: seqCam, read: seqRead, fix: fixOn ? { n: fixCount, amb: fixAmb } : liveFix ? { n: liveFix.count } : null } : null })}\n`,
      );
  }
}, 3600000);
