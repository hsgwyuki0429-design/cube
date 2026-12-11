// 読めないマスに正解の ID を入れたときの上限（docs/history.md の「読めないマスに正解の ID を入れたときの上限」）: 認識のフレームごとに
// （src/vision/arucoFrame.ts の idFunnel.tap。realVideo の REAL_ORACLE）、正解（buildTruth か cam2 の正解: 手順と時刻）と姿勢から
// 「見えているはずなのに ID のないマス」を出し、理由を分け、決めた入れ方でそのマスに正解の ID を入れる。本体は変えない（tap は認識の結果の
// 面 r.faces をそのまま受け取るので、ここで書き足した ID・面がそのフレームの FrameResult になる。フレームの間で引き継ぐもの（格子で追う・
// ID なし追跡）はその前に決まっているので、入れた ID は次のフレームの認識に効かない）。
//   正解の向きと状態: 面の ID といちばん合う（24 通りの向き × 正解の前後 300ms にありえる状態）の組（3 つ以上・8 割以上か、2 つ以上で食い違いなし）。
//     同点の組は全部残し（1 面だけ見えていると、面を回したのかキューブを回したのかが分からない）、向きが 2 つ以上なら前の向きに絞る。
//     入れるのは、残った組のどれでも同じステッカーになるマスだけ（正解の手の時刻は観測から決めたものなので、時刻では状態を選ばない）。
//     決まらなければ 250ms 以内の前のフレームの向き（面の ID と食い違わないときだけ）
//   姿勢: 本体と同じ FocalTracker（面の格子 H から）。面のないフレームは、250ms 以内の前の姿勢から読めたマーカーで当てはめ直した姿勢
//     （M2 の部品 markerFirst。読みには行かない）で、当てたマーカーが前の向きの正解の状態と 2 つ以上・8 割以上合うときだけ。当てはめ直せなければ
//     100ms 以内の前の姿勢のまま（M2 の v0。前の姿勢で当てたマーカーが食い違わないときだけ）
//   見えているはずのマス: 姿勢で面がカメラを向いている（法線との角度 70° 未満）・マスの 4 隅が画像の中。姿勢がなければ組めた面のマスだけ
//   理由（この順に最初に当てはまるもの）:
//     noface  面が組めない: フレームに正面のある面が 1 つもない（組めなかった・面の割り当ての入れ替わり・正面なし（62°）で捨てた）か、
//             1 列・1 枚の面しかない
//     offgrid 格子の外: ほかの面は組めたが、この面は組めていない（1 列・1 枚の面の外のマスも）
//     layer   回している層: 正解の手の回し始め 50ms 前〜回し終わり 50ms 後に動くマス、または認識が層の格子で置いたマス
//     finger  指で隠れた: 指の判定（skinFraction の暗い点を数えない L30 の版: 今の判定は赤・橙・白を指と見る: docs/history.md）> 0.15
//     blur    ぶれ: 1 フレーム（60fps に直した）でのマスの中心の動き（前の姿勢 50ms 以内から）がマーカーのマス（符号の 1 マス）より大きい
//     small   遠い・小さい: マーカーのマス（マスのいちばん短い辺から）が 3px より小さい
//     other   その他（圧縮・暗い・反射など）
//   入れ方（mode）: none（入れない。数えるだけ）・all（全部）・only:理由（その理由のマスだけ）・rand:0.25（マスごと・フレームごとに 25%。
//     同じ時刻・マスなら毎回同じ）。入れる ID は時刻 t の正解の状態（回している手は回し始めと回し終わりの真ん中で切り替える）。
//     面のないマスには、姿勢から作った格子の面を足す（マーカーの位置のずれ shift は入らないので、手の時刻の判定には効かない）
//   入れ方の後ろの印（/ で区切る。例 only:blur/safe・all/safe/noinf）: 正しい ID を入れて悪くなったのが実験のせいかを分ける（docs/history.md の
//     「正しい ID を足して悪くなった 2 本」）。
//     safe   回している最中かもしれないマスには入れない: 時刻 t にありえる正解の状態（前後 300ms。時刻を等分で当てた区切りの間（正解の
//            retimed.groups の split）はその間のどこでも）のどれかで違うステッカーになるマス。正解の手の時刻がずれていると、回す前・後を逆に入れうる
//     noinf  正解の推定の手（inferred）の時刻にありえる間（同じ広さ）には入れない
//     risk   回している最中かもしれないマスだけに入れる（safe の逆）。t:a:b  時刻 a〜b 秒のフレームだけに入れる（原因の観測を狭める）
//     drop:p:seed  入れるはずのマスを、時刻とマスで決まる割合 p だけ無作為に外す（safe・noinf の比べ: 同じ数を外しただけで変わるか）
//   入れたマスのうち、上の safe で外すもの（risk）と、狭い範囲（回し始め 50ms 前〜回し終わり 50ms 後に動く: move）を数える（injectedRisk・injectedMove）
import { type CubeState, VIEW, applyMove } from "../../../src/cube/model";
import { stickerIds } from "../../../src/cube/stickers";
import { type VisibleFace, cellH } from "../../../src/aruco/cube";
import type { StickerDesign } from "../../../src/aruco/design";
import type { StickerScheme } from "../../../src/aruco/codes";
import type { Marker } from "../../../src/aruco/detect";
import { type CamPose, DEFAULT_MARKER_FIRST, camPoseOf, faceHomography, facing, latticeImg, markerFirst, project } from "../../../src/aruco/markerFirst";
import type { FunnelFrame } from "../../../src/vision/arucoFrame";
import { type Mat3, type Pt, applyH } from "../../../src/vision/homography";
import type { PixelSource } from "../../../src/vision/image";
import { FocalTracker } from "../../../src/vision/pose";
import { latticeFit, mulTV } from "./markerFirstTap";
import { skinFractionLight } from "./unreadTap";

export const REASONS = ["noface", "offgrid", "layer", "finger", "blur", "small", "other"] as const;
export type Reason = (typeof REASONS)[number];
export const REASON_NAMES: Record<Reason, string> = {
  noface: "面が組めない",
  offgrid: "格子の外",
  layer: "回している層",
  finger: "指で隠れた",
  blur: "ぶれ",
  small: "遠い・小さい",
  other: "その他",
};

export interface OracleTruth {
  startState: number[];
  moves: { move: number; start: number; end: number; inferred?: boolean }[];
  retimed?: { groups?: { from: number; to: number; how: "one" | "split" | "keep" }[] };
}

export interface OracleStats {
  frames: number; // 範囲（ソルブ中）のフレーム
  faceFrames: number; // 正面のある面が組めたフレーム
  nofaceFrames: number; // 組めなかったフレーム
  nofacePosed: number; // そのうち姿勢と向きが決まった（入れられる）
  nofaceStale: number; // そのうち前の姿勢のまま（100ms 以内）
  nofaceFail: { nolast: number; nopose: number; nomatch: number }; // 決まらなかった: 250ms 以内の前の姿勢がない・マーカーで当てはめ直せない・当てたマーカーが正解の状態と合わない
  oriUnknown: number; // 面はあるが正解の向きが決まらない（入れない）
  oriWhy: number[]; // 向きが決まらないフレームの読めた ID の数 0・1・2・3 以上
  ambiguous: number; // 入れようとしたが、前後の状態のどちらか読みから決まらない（入れない）
  visible: number; // 見えているはずのマス
  read: number; // そのうち ID のあるマス
  readWrong: number; // そのうち正解と違う ID（回している層は前後どちらかと合えばよい）
  unread: Record<Reason, number>;
  injected: Record<Reason, number>;
  injectedRisk: Record<Reason, number>; // 入れたうち、回している最中かもしれないマス（/safe で外すもの）
  injectedMove: Record<Reason, number>; // 入れたうち、正解の手の時刻（前後 50ms）に動くマス
  skippedRisk: number; // /safe で外した
  skippedInf: number; // /noinf で外した
}
const newStats = (): OracleStats => ({
  frames: 0,
  faceFrames: 0,
  nofaceFrames: 0,
  nofacePosed: 0,
  nofaceStale: 0,
  nofaceFail: { nolast: 0, nopose: 0, nomatch: 0 },
  oriUnknown: 0,
  oriWhy: [0, 0, 0, 0],
  ambiguous: 0,
  visible: 0,
  read: 0,
  readWrong: 0,
  unread: Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>,
  injected: Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>,
  injectedRisk: Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>,
  injectedMove: Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>,
  skippedRisk: 0,
  skippedInf: 0,
});

const ANGLE_COS = Math.cos((70 * Math.PI) / 180);
const KEEP_MS = 250;
const STALE_MS = 100;
const MOVE_PAD = 50;
const WIN_MS = 300; // 正解の手の時刻のずれを許す幅（buildTruth の時刻は観測の時刻: 回した時刻と 100〜250ms ずれる）
const SMALL_PX = 3;
const STICKER = 0.9; // ステッカーの辺（マスの間隔 = 1。unreadTap の S の初めの値）

// 同じ入力なら同じ値（0〜1）
function hash01(a: number, b: number, c: number, seed: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b + 17, 0x85ebca6b) ^ Math.imul(c + 101, 0xc2b2ae35) ^ seed) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0; // 符号なしに（符号つきのままだと半分が負で、どの割合でもほぼ全部入れていた）
  return h / 4294967296;
}

interface TagState {
  focal: FocalTracker;
  // 最後に姿勢と向きが決まったフレーム（面の組めたフレームか、面のないフレームでマーカーから当てはめ直したもの）。anchor: 面の組めた最後の時刻
  last: { t: number; pose: CamPose; o: number; anchor: number } | null;
  stats: OracleStats;
}
type Read = { slot: number; cell: number; id: number };
type Pair = { o: number; j: number };

export type Injection = { t: number; tag: string; slot: number; cell: number; id: number; reason: Reason; risk: boolean; move: boolean };

export class OracleTap {
  private ids: Int16Array[] = []; // 手を j 回した状態の facelet → ステッカー
  private tags = new Map<string, TagState>();
  private ulo: number[] = []; // 手 k を回しうる時刻の幅（前後 300ms。等分で当てた区切りの間はその間全体）
  private uhi: number[] = [];
  private base: string;
  private flags: Set<string>;
  log: Injection[] = []; // 入れたマス（精密解析 R だけ）
  reads: { t: number; r: number[] }[] = []; // 面のあるフレームで本当に読めた ID（精密解析 R だけ。slot*9+cell, id の組の並び）: 入れた ID を前後の本当の読みと比べる
  constructor(
    private truth: OracleTruth,
    mode: string,
    private range: [number, number], // 数える範囲（ms）。入れるのは全部の時刻
    private tagsOn: string[] = ["L", "R"],
    private seed = 1,
  ) {
    let s: CubeState = Uint8Array.from(truth.startState);
    this.ids.push(stickerIds(s));
    for (const m of truth.moves) {
      s = applyMove(s, m.move);
      this.ids.push(stickerIds(s));
    }
    this.base = mode.split("/")[0];
    this.flags = new Set(mode.split("/").slice(1));
    const ms = truth.moves;
    this.ulo = ms.map((m) => m.start - WIN_MS);
    this.uhi = ms.map((m) => m.end + WIN_MS);
    for (const g of truth.retimed?.groups ?? [])
      if (g.how === "split")
        for (let k = g.from; k < g.to; k++) {
          this.ulo[k] = Math.min(this.ulo[k], ms[g.from].start - WIN_MS);
          this.uhi[k] = Math.max(this.uhi[k], ms[g.to - 1].end + WIN_MS);
        }
  }
  // 時刻 t にありえる正解の状態（広い幅: 等分で当てた区切りの間も）
  private wideCands(t: number): number[] {
    const n = this.truth.moves.length;
    const out: number[] = [];
    for (let j = 0; j <= n; j++) if ((j === 0 || this.ulo[j - 1] <= t) && (j === n || this.uhi[j] >= t)) out.push(j);
    return out;
  }
  private nearInferred(t: number): boolean {
    return this.truth.moves.some((m, k) => m.inferred && this.ulo[k] <= t && this.uhi[k] >= t);
  }
  // 入れる前の確かめ: risk（ありえる状態のどれかで違うステッカー）・move（前後 50ms に動く）。/safe・/noinf なら入れない（false）
  private check(st: OracleStats, count: boolean, P: Pair[], slot: number, cell: number, id: number, t: number, moving: Set<number>, reason: Reason, tag: string): boolean {
    const wide = this.wideCands(t);
    const risk = P.some((p) => wide.some((j) => this.ids[j][VIEW[(p.o * 6 + slot) * 9 + cell]] !== id));
    const move = P.some((p) => moving.has(VIEW[(p.o * 6 + slot) * 9 + cell]));
    if (this.flags.has("risk") && !risk) return false;
    for (const f of this.flags)
      if (f.startsWith("t:")) {
        const [, a, b] = f.split(":").map(Number);
        if (t < a * 1000 || t > b * 1000) return false;
      }
    if (this.flags.has("safe") && risk) {
      if (count) st.skippedRisk++;
      return false;
    }
    if (this.flags.has("noinf") && this.nearInferred(t)) {
      if (count) st.skippedInf++;
      return false;
    }
    for (const f of this.flags)
      if (f.startsWith("drop:")) {
        const [, p, seed] = f.split(":");
        if (hash01(Math.round(t * 10), slot, cell, 7919 * Number(seed ?? 1)) < Number(p)) {
          if (count) st.skippedRisk++;
          return false;
        }
      }
    if (count) {
      st.injected[reason]++;
      if (risk) st.injectedRisk[reason]++;
      if (move) st.injectedMove[reason]++;
    }
    if (tag === "R") this.log.push({ t, tag, slot, cell, id, reason, risk, move });
    return true;
  }

  stats(tag: string): OracleStats {
    return this.state(tag).stats;
  }
  private state(tag: string): TagState {
    let s = this.tags.get(tag);
    if (!s) this.tags.set(tag, (s = { focal: new FocalTracker(), last: null, stats: newStats() }));
    return s;
  }

  // 時刻 t にありえる正解の状態（手を j 回した状態。正解の時刻は観測から決めたもので回した時刻とずれるので前後 WIN_MS）と、動くマス（facelet）
  private truthAt(t: number): { cands: number[]; moving: Set<number> } {
    const ms = this.truth.moves;
    const n = ms.length;
    const cands: number[] = [];
    for (let j = 0; j <= n; j++) if ((j === 0 || ms[j - 1].start <= t + WIN_MS) && (j === n || ms[j].end >= t - WIN_MS)) cands.push(j);
    const moving = new Set<number>();
    for (let j = 0; j < n; j++) {
      if (ms[j].start - MOVE_PAD > t) break;
      if (ms[j].end + MOVE_PAD < t) continue;
      const a = this.ids[j];
      const b = this.ids[j + 1];
      for (let f = 0; f < 54; f++) if (a[f] !== b[f]) moving.add(f);
    }
    return { cands, moving };
  }

  // 読めた ID といちばん合う向きと状態の組（同点は全部: 1 面だけ見えているときは、その面を回したのかキューブを回したのかが分からない）。
  // 3 つ以上・8 割以上か、2 つ以上で食い違いなし。向きが 2 つ以上残れば、前の向き（prefer）があればそれに絞る（続いていると見る）。
  // single: 渡した向き 1 つで、min 以上・8 割以上（min 0 なら食い違いなし。読めた ID がなくてもよい）
  private choose(reads: Read[], os: number[], cands: number[], prefer: number | null, single = false, min = 0): Pair[] | null {
    const total = reads.length;
    let best = -1;
    let P: Pair[] = [];
    for (const o of os)
      for (const j of cands) {
        let n = 0;
        for (const r of reads) if (this.ids[j][VIEW[(o * 6 + r.slot) * 9 + r.cell]] === r.id) n++;
        if (n > best) {
          best = n;
          P = [];
        }
        if (n === best) P.push({ o, j });
      }
    if (single) {
      if (min > 0 ? best < min || best < 0.8 * total : best < total) return null;
    } else if (!((best >= 3 && best >= 0.8 * total) || (best >= 2 && best === total))) return null;
    if (prefer !== null && new Set(P.map((p) => p.o)).size > 1 && P.some((p) => p.o === prefer)) P = P.filter((p) => p.o === prefer);
    return P;
  }
  // 組のどれでも同じなら、そのマスのステッカー（違えば -1: どれか決まらないので入れない）
  private idOf(P: Pair[], slot: number, cell: number): number {
    const v = this.ids[P[0].j][VIEW[(P[0].o * 6 + slot) * 9 + cell]];
    return P.every((p) => this.ids[p.j][VIEW[(p.o * 6 + slot) * 9 + cell]] === v) ? v : -1;
  }

  private want(reason: Reason, t: number, slot: number, cell: number): boolean {
    const m = this.base;
    if (m === "none") return false;
    if (m === "all") return true;
    if (m.startsWith("only:")) return m.slice(5).split("+").includes(reason);
    if (m.startsWith("rand:")) return hash01(Math.round(t * 10), slot, cell, this.seed) < Number(m.slice(5));
    throw new Error(`入れ方が分からない: ${m}`);
  }

  tap = (x: { img: PixelSource; t: number; tag: string; det: Marker[]; faces: VisibleFace[]; frame: FunnelFrame; design: StickerDesign; scheme: StickerScheme }) => {
    if (!this.tagsOn.includes(x.tag)) return;
    const { img, t, design } = x;
    const W = img.width;
    const Hh = img.height;
    const ts = this.state(x.tag);
    const st = ts.stats;
    const count = t >= this.range[0] && t <= this.range[1];
    if (count) st.frames++;
    const tr = this.truthAt(t);
    // 正面のある面が出る（出さないフレームは面を全部捨てる）。1 列・1 枚の面だけのフレームも面なし（M1 の「面 0」と同じ: その面の置き方は推測）
    const hasFront = x.frame.faces.length > 0;
    const faces = hasFront && x.faces.some((f) => !f.partial) ? x.faces : [];
    const last = ts.last && t - ts.last.anchor <= KEEP_MS ? ts.last : null;
    if (count) {
      if (faces.length) st.faceFrames++;
      else st.nofaceFrames++;
    }

    // 面のないフレーム: 前の姿勢（250ms 以内）から読めたマーカーで姿勢を当てはめ直し（M2 の部品 markerFirst。読みには行かない）、
    // 当てたマーカーで向きと状態を確かめてから、見えているはずのマスに入れる
    if (!faces.length) {
      if (!last) {
        if (count) st.nofaceFail.nolast++;
        return;
      }
      const centers = new Map<number, number>();
      for (let slot = 0; slot < 6; slot++) centers.set(slot, Math.floor(VIEW[(last.o * 6 + slot) * 9 + 4] / 9));
      const mf = markerFirst(img as never, x.det, last.pose, x.scheme, design, STICKER, centers, { ...DEFAULT_MARKER_FIRST, read: false });
      const placed = mf.placed.filter((p) => !p.why).map((p) => ({ slot: p.slot, cell: p.cell, id: p.id }));
      let ch = mf.pose ? this.choose(placed, [last.o], tr.cands, null, true, 2) : null;
      let pose = mf.pose;
      // 当てはめ直せない（マーカーが 2 枚より少ない・合わない）: 100ms 以内なら前の姿勢のまま（M2 の v0）。前の姿勢で当てたマーカーが食い違わないときだけ
      if (!ch && t - last.t <= STALE_MS) {
        const first = mf.first.map((p) => ({ slot: p.slot, cell: p.cell, id: p.id }));
        ch = this.choose(first, [last.o], tr.cands, null, true, 0);
        pose = last.pose;
        if (ch && count) st.nofaceStale++;
      }
      if (!ch || !pose) {
        if (count) {
          if (!mf.pose) st.nofaceFail.nopose++;
          else st.nofaceFail.nomatch++;
        }
        return;
      }
      if (count) st.nofacePosed++;
      ts.last = { t, pose, o: last.o, anchor: last.anchor };
      const add: VisibleFace[] = [];
      for (let slot = 0; slot < 6; slot++) {
        if (facing(pose, slot) <= ANGLE_COS) continue;
        const H = faceHomography(pose, slot);
        if (!H) continue;
        let face: VisibleFace | null = null;
        for (let cell = 0; cell < 9; cell++) {
          if (!inImage(H, cell, W, Hh)) continue;
          if (count) {
            st.visible++;
            st.unread.noface++;
          }
          if (!this.want("noface", t, slot, cell)) continue;
          const id = this.idOf(ch, slot, cell);
          if (id < 0) {
            if (count) st.ambiguous++;
            continue;
          }
          if (!this.check(st, count, ch, slot, cell, id, t, tr.moving, "noface", x.tag)) continue;
          face ??= newFace(slot, H);
          put(face, cell, id);
        }
        if (face) add.push(face);
      }
      if (add.some((f) => f.slot === 2)) {
        x.faces.length = 0; // 正面のない面（捨てられる）・1 列・1 枚の面は外して、作った面だけにする（そのマスも見えていれば正解を入れた）
        x.faces.push(...add);
      }
      return;
    }

    // 面のあるフレーム: 向きと状態（面の ID から）・姿勢（本体と同じ FocalTracker）
    const reads: Read[] = faces.flatMap((f) => f.ids.flatMap((id, cell) => (id >= 0 ? [{ slot: f.slot, cell, id }] : [])));
    if (x.tag === "R") this.reads.push({ t, r: reads.flatMap((q) => [q.slot * 9 + q.cell, q.id]) });
    const ch =
      this.choose(
        reads,
        Array.from({ length: 24 }, (_, k) => k),
        tr.cands,
        last ? last.o : null,
      ) ?? (last ? this.choose(reads, [last.o], tr.cands, null, true, 0) : null);
    let pose: CamPose | null = null;
    const p = ts.focal.estimate(
      faces.map((f) => ({ slot: f.slot, H: f.H, rot: 0, held: !!f.partial })),
      W,
      Hh,
    );
    if (p && p.err < Math.max(4, W / 100)) pose = camPoseOf(p, W, Hh);
    if (!ch) {
      if (count) {
        st.oriUnknown++;
        st.oriWhy[Math.min(3, reads.length)]++;
        if (process.env.ORACLE_DEBUG && reads.length >= 3 && x.tag === "R")
          process.stdout.write(`向き? ${(t / 1000).toFixed(3)} ${faces.map((f) => `${f.slot}:${f.ids.join(",")}${f.partial ? "p" : ""}`).join(" ")} last ${last ? last.o : "-"}\n`);
      }
      return;
    }
    const o = ch[0].o; // 理由（動くマス）と読みの誤りに使う向き（組が 2 つ以上でも、入れるのはどれでも同じマスだけ）
    // 動き（ぶれ）: 50ms 以内の前の姿勢から
    const prev = pose && ts.last && t - ts.last.t <= 50 ? ts.last : null;
    const G = prev && pose ? latticeFit(pose, prev.pose, W, Hh) : null;
    const bySlot = new Map(faces.map((f) => [f.slot, f]));
    for (let slot = 0; slot < 6; slot++) {
      const f = bySlot.get(slot);
      const full = f && !f.partial ? f : null;
      let Hs: Mat3 | null = null;
      if (full) Hs = full.H;
      else if (pose && facing(pose, slot) > ANGLE_COS) Hs = faceHomography(pose, slot);
      if (!Hs) continue;
      let made: VisibleFace | null = null;
      for (let cell = 0; cell < 9; cell++) {
        const Hc = full ? cellH(full, cell) : Hs;
        if (!inImage(Hc, cell, W, Hh)) continue;
        const facelet = VIEW[(o * 6 + slot) * 9 + cell];
        const id = f?.ids[cell] ?? -1;
        if (count) st.visible++;
        if (id >= 0) {
          if (count) {
            st.read++;
            if (!ch.some((p) => tr.cands.some((j) => this.ids[j][VIEW[(p.o * 6 + slot) * 9 + cell]] === id))) st.readWrong++;
          }
          continue;
        }
        let reason: Reason;
        if (!full) reason = "offgrid";
        else if (tr.moving.has(facelet) || full.layer?.cells.includes(cell)) reason = "layer";
        else if (skinFractionLight(img, Hc, cell, 30) > 0.15) reason = "finger";
        else {
          const mod = moduleOf(Hc, cell, design);
          let motion = 0;
          if (prev && G && pose) {
            const X = latticeImg(slot, (cell % 3) + 0.5, Math.floor(cell / 3) + 0.5);
            const a = project(pose, X);
            const b = project(prev.pose, mulTV(G, X));
            if (a && b) motion = Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(1, (t - prev.t) / 16.7);
          }
          reason = motion > mod ? "blur" : mod < SMALL_PX ? "small" : "other";
        }
        if (count) st.unread[reason]++;
        if (!this.want(reason, t, slot, cell)) continue;
        const want = this.idOf(ch, slot, cell);
        if (want < 0) {
          if (count) st.ambiguous++;
          continue;
        }
        if (!this.check(st, count, ch, slot, cell, want, t, tr.moving, reason, x.tag)) continue;
        if (f) put(f, cell, want);
        else {
          made ??= newFace(slot, Hs);
          put(made, cell, want);
        }
      }
      if (made) x.faces.push(made);
    }
    if (pose) ts.last = { t, pose, o, anchor: t };
  };
}

function newFace(slot: number, H: Mat3): VisibleFace {
  const outline = (
    [
      [0, 0],
      [3, 0],
      [3, 3],
      [0, 3],
    ] as Pt[]
  ).map(([u, v]) => applyH(H, u, v));
  return { slot, H, colors: new Array(9).fill(-1), ids: new Array(9).fill(-1), conf: new Array(9).fill(0), outline };
}
function put(f: VisibleFace, cell: number, id: number): void {
  f.ids[cell] = id;
  f.colors[cell] = Math.floor(id / 9);
  f.conf[cell] = 1;
}
function corners(H: Mat3, cell: number): Pt[] {
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  return (
    [
      [c, r],
      [c + 1, r],
      [c + 1, r + 1],
      [c, r + 1],
    ] as Pt[]
  ).map(([u, v]) => applyH(H, u, v));
}
function inImage(H: Mat3, cell: number, W: number, Hh: number): boolean {
  return corners(H, cell).every(([u, v]) => Number.isFinite(u) && Number.isFinite(v) && u >= 0 && v >= 0 && u < W && v < Hh);
}
// マーカーのマス（符号の 1 マス。px）: マスのいちばん短い辺 × ステッカー × マーカーの辺 / 5
function moduleOf(H: Mat3, cell: number, design: StickerDesign): number {
  const p = corners(H, cell);
  let side = Infinity;
  for (let i = 0; i < 4; i++) side = Math.min(side, Math.hypot(p[(i + 1) % 4][0] - p[i][0], p[(i + 1) % 4][1] - p[i][1]));
  return (side * STICKER * design.side) / 5;
}
