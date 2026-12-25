// ソルブ後の手順の再構成（時間をかけてよい、正確さ優先の経路）。リアルタイムの追跡とは別に動かす。
//
// 始まりの状態（スクランブル後）と終わりの状態（完成）の両方が分かっているので、
//   前向き: 始まりの状態から、観測を順に説明する仮説をたくさん（ビーム）持って進める
//   後ろ向き: 終わりの状態から、観測を逆順に説明する仮説を持って戻る（手は逆向きになる）
// の 2 本を走らせ、途中のどこかの観測で「同じ状態・同じ姿勢」になる仮説どうしを、合計のコストが
// 最も小さくなる所でつなぐ。指で隠れて途中がしばらく分からなくても、前後の両側から辻褄の合う道を選べる。
// つながらなければ、前向きの結果を終わりの状態に合わせる（finish）。
import { hash53, hashState } from "../cube/hash";
import { type CubeState, MOVE_SRC, NUM_MOVES, inverseMove, redundantAfter, statesEqual } from "../cube/model";
import { DEFAULT_DECODER, type DecoderOptions, type Hypothesis, MoveDecoder } from "./decoder";
import { lastPll } from "./lastPll";
import type { DecodedMove, Observation } from "./types";

export interface OfflineOptions {
  decoder: Partial<DecoderOptions>;
  // 後ろ向きだけの DecoderOptions.deepAlways（省けば decoder と同じ。前向きだけ近道を外して比べるとき: RefineInput.firstDeepAlwaysBack）
  backDeepAlways?: number;
  bridge?: boolean; // つながらないときに隠れた区間を橋渡しするか（既定 true）
  // 解き直しの間、ときどき呼ぶ（呼ぶ側に「動いている」と知らせる: 解析の Worker から本体へ。本体は知らせが STALL_MS 届かないと止まったとみなす）
  tick?: () => void;
  // 後ろ向きに使う時間の上限（ms）。超えたらそこまでの後ろ向きでつなぐ・橋渡しする・前向きを補う。録画の画質が悪く後ろ向きが見失ったまま
  // 全観測を探すと、iPhone では 20 秒を超えた（結果を出すことを優先する）
  backwardMs?: number;
  // 後ろ向きだけでたどり着いた始まりの状態（渡された始まりの状態と違う: スクランブルを間違えて回した）を認めてよいか。until: その答えの
  // 最初の手の回し始め（それより前のフレームは始まりの状態のはず）。認めなければ backward にせず、橋渡し・前向きを補う・届かないに進む
  // （精密解析は回し始める前に確かに読めたステッカーと照らす: src/track/startCheck.ts。渡さなければ今までどおり認める）
  startCheck?: (state: CubeState, until: number) => boolean;
  // 解き直し全体の時間の上限（performance.now() の時刻）。過ぎたら、そこまでの前向きの結果（終わりに届かない）を返す（timedOut）。
  // 後ろ向きだけの答えを認めなかった後の深い 2 回目（refine.ts）で使う
  deadline?: number;
  // 止めた後の画面に見せる探索の進み（src/vision/showFeed.ts）。観測を 1 つ進めるたびに呼ぶだけで、解き方は変えない
  onSearch?: (e: SearchStep) => void;
  // 調査用: 解き直しの段ごとにかかった時間（ms）を書き込む（tests/debug/deepThin.debug.test.ts）。解き方は変えない
  stats?: OfflineStats;
  // 読みが薄い観測（とその後しばらく）だけ候補を広げる（ThinOptions。省けば今まで通り）
  thin?: ThinOptions;
  // 読みの多い観測だけ候補を絞る（RichOptions。省けば今まで通り。薄い観測として広げる所は広げたまま）
  rich?: RichOptions;
  // つなぐ所がまだ見つからないまま、後ろ向きの一番よい仮説が観測と合わない（矛盾 LOST_COST 以上）状態がこれだけ（ms・4 観測以上）続いたら、
  // 後ろ向きをそこでやめる（橋渡しへ進む）。省けば今まで通り最初の観測まで（または backwardMs まで）進める。見失った後ろ向きは最初の観測まで
  // 進んでも、後ろ向きだけの答え（見失いが 4 観測続くと認めない）にもならない
  backLostMs?: number;
  // 隠れた区間の橋渡しで調べる観測の数の上限（後ろ向きの仮説のある観測で数える。省けば BRIDGE_MS の時間まで）。計算機の速さによらない
  bridgeSteps?: number;
  // 前向きが終わりに届かないとき、最後の PLL を覚えた手順でつなぐ（lastPll.ts）。つなげるなら、後ろ向きは PLL の前まで進めてもつながらなければやめる
  knownPll?: boolean;
  // 解き直し全体で評価してよい候補の数（前向きをここで進めるならその分も・後ろ向き。MoveDecoder.totalExpanded）。超えたら deadline と同じく
  // そこで打ち切る（timedOut）。計算機の速さによらない上限（同じソルブならどの端末でも同じ答え）
  maxEvals?: number;
  // true: 前後がつながらず後ろ向きだけの答えもないとき、隠れた区間の橋渡し・前向きを補う所へ進まずに返す（OfflineResult.resume で
  // 後から続ける）。精密解析は 1 回目がつながらなければ 2 回目に入るので、2 回目が推定なしでつながればこの続きは要らない（refine.ts）
  defer?: boolean;
  // 前後とも見失い（lostFromAt）、前向きが見失い始めた観測より ms 前まで後ろ向きを進めてもつながらなければ、そこで一度橋渡しを試し、足した手が
  // enough 以下ならそれを答えにする（後ろ向きを最初の観測まで進めない）。そうでなければ今まで通り続ける。enough が負なら橋渡しを試さずに
  // 後ろ向きをやめる。終わり近くで隠れた所（指で隠して回した PLL）で、見失った後ろ向きがソルブ全体を戻っていた
  earlyBridge?: { ms: number; enough: number };
  // 後ろ向きで評価してよい候補の数（MoveDecoder.totalExpanded）。超えたら backwardMs と同じく後ろ向きをそこでやめて、つなぐ・橋渡しへ進む
  // （maxEvals と違って打ち切った答えにはしない）。計算機の速さによらない
  backwardEvals?: number;
  // 探す所（前向きをここで進めるならその分と後ろ向き）の時間の上限（performance.now() の時刻）。過ぎたら後ろ向きはそこでやめて、つなぐ・
  // 橋渡し・前向きを補う所へ進む（deadline と違って橋渡し・補う所は続ける）。前向きの途中で過ぎたら、前向きの結果（終わりに届かない）を
  // 返す（timedOut）。深い 2 回目（refine.ts の DEEP_MS）で使う
  searchDeadline?: number;
  // searchDeadline の量の版: 前向き（ここで進める分）と後ろ向きで評価した候補の数の合計。計算機の速さによらない
  searchEvals?: number;
}

// 読みが薄い区間だけ、候補の数（beamWidth）と 3 手より深く探す仮説の数（deepHyps）を広げる。前向きは時刻の順、後ろ向きは逆の順に、
// それまでの観測だけで決める（前向きはソルブ中に観測が出るたびに進めるので、先の観測は見ない）
export interface ThinOptions {
  maxIds: number; // 観測で読めた ID（マスの数）がこれ以下なら薄い
  gapMs: number; // 前の観測からの間がこれ以上なら薄い（その間に何手も入りうる）
  holdMs: number; // 薄い観測の後、これだけの間は広げたまま（正解が候補に残ったまま、読みの多い所まで運ぶ）
  beamWidth: number;
  deepHyps: number;
  // false: 前向きだけ広げる（後ろ向きは止めた後に走るので、広げた分がそのまま待ちになる。前向きはソルブ中に観測ごとに進めておける）
  backward?: boolean;
  // 後ろ向きで広げるときの候補の数・深く探す仮説の数（省けば beamWidth・deepHyps）
  backBeamWidth?: number;
  backDeepHyps?: number;
  // 広げた観測で 1 観測に探す手の数（省けば decoder.maxMovesPerStep のまま）
  maxMoves?: number;
  // 候補の点差が詰まっている（探索が迷っている）: 観測の前の候補のうち一番から 1 以内のものがこれだけ以上なら、その観測も広げる
  crowd?: number;
}

// 調査用: 段ごとの時間（ms）と、後ろ向きを止めた観測（backStop: 何番目の観測まで後ろ向きに進めたか。最後まで進めたら 0）
export interface OfflineStats {
  fwdMs: number;
  backMs: number;
  bridgeMs: number;
  finishMs: number;
  backStop: number;
  backLost?: boolean; // 後ろ向きを見失いでやめた（backLostMs）
  fwdEvals?: number; // 評価した候補の数（前向きはここで進めた分だけ）
  backEvals?: number;
  bridgeSteps?: number; // 橋渡しで調べた観測の数
  searchCut?: "fwd" | "back"; // 探す所の上限（searchDeadline・searchEvals）で前向き・後ろ向きをやめた
  knownPll?: boolean; // 最後の PLL を覚えた手順でつないだ（OfflineOptions.knownPll）
  earlyBridge?: boolean; // 後ろ向きを途中でやめて橋渡しで答えた（OfflineOptions.earlyBridge）
}

// 探索の 1 歩: 前向き（f）・後ろ向き（b）がその観測（時刻 t）まで進んだときの仮説。meetT: つないだ所（見つかっていれば、その観測の時刻）。
// bridge・finish: 前後がつながらず、隠れた区間の橋渡し・前向きを補う所に進んだ
export type SearchStep = { dir: "f" | "b"; t: number; hyps: readonly Hypothesis[]; meetT?: number | null } | { dir: "bridge" | "finish" };

export const DEFAULT_OFFLINE: OfflineOptions = {
  // 見失いからの復帰探索はしない（前後からつなぐ・橋渡しで補う方が正確で速い）。
  // 1 観測に 4 手まで。速い所では観測の間に 4 手入る（実物のソルブ IMG_5049 の 5Mbps の最後の 2 秒: 3 手までだと正しい道を表せず、
  // 読みと 5 マス食い違う別の手順（B' L' F L B …）で完成までつなぎ、6 手を確定のまま間違えた）。3 手より深く探すのは上位 16 仮説だけ
  // （全部だと 2〜3 倍遅く、外れ値で 26 秒。8 では外れ値 25 秒）。実物 5 本 × 原画質・5Mbps・2.5Mbps（60・30fps）で、ほかの手順は
  // 変わらず（読みとの食い違いは同じか少ない）、Node の解き直し 1.0〜2.6 → 1.4〜9.8 秒
  // 候補 128: 正解がいったん候補から消えると、戻れるかは運次第だった（IMG_5048 の 2.5Mbps の 43.7 秒: 64 では戻れず 27 秒探して
  // 完成までつながらない、128 では 7 秒でつながる）。実物 4 本 × 5Mbps・2.5Mbps で 1 枚の観測（ARUCO_OBSERVER の transient）と合わせて
  // 8/8 が正解と同じ手順（64 では 7/8）、つながる場合の解き直しは 2 割ほど長い
  decoder: { beamWidth: 128, maxMovesPerStep: 4, deepHyps: 16, lostAfter: 1000 },
};

// 広げ方の値（OfflineOptions.thin に渡す。**既定の解き直しでは使わない**: RefineInput.thin・?thin=1 のときだけ）。bench-2 の 70 本で選んだ
// 「Ff」（docs/history.md の「深い解き直しを待たないために」）: 読めた ID 3 以下か前の観測から 300ms 以上の観測と、その後 300ms を、候補 1024・
// 深く探す仮説 128 に。前向きだけ（後ろ向きも広げると止めた後の解き直しの中央が 2.7 → 8 秒に延びた）。1 回目でつながる本が増え（2 回目 15 → 10 本）
// 確定の間違いも減るが、前向きの時間が約 3 倍（ソルブ中に精密解析の Worker で認識と同じ所で進めるので、実機では待ちに足される見込み）
export const THIN_OFFLINE: ThinOptions = { maxIds: 3, gapMs: 300, holdMs: 300, beamWidth: 1024, deepHyps: 128, backward: false };
// 精密解析の既定（RefineInput.thin を省いたとき・"light"）: 薄い観測そのものだけ（その後は広げない: holdMs 0）を候補 512・深く探す仮説 64 に。前向きだけ。
// 1×1 の 24 本で 2 回目に入る本 6 → 5・前向き 1.1 倍（docs/history.md の「前向きを軽くする・2 回目の前向きを 1 回目の途中から」）
export const THIN_LIGHT: ThinOptions = { maxIds: 3, gapMs: 300, holdMs: 0, beamWidth: 512, deepHyps: 64, backward: false };

const idsOf = (o: Observation): number => {
  let n = 0;
  for (const f of o.faces) if (f.ids) for (let i = 0; i < f.ids.length; i++) if (f.ids[i] >= 0) n++;
  return n;
};
export interface RichOptions {
  minIds: number; // 観測で読めた ID（マスの数）がこれ以上なら読みが多い
  beamWidth: number;
  deepHyps: number;
  forward?: boolean; // 前向きも絞る（既定 false）
  backward?: boolean; // 後ろ向きを絞る（既定 true: 止めた後の待ちはほぼ後ろ向き）
}

// thin（薄い観測を広げる）と rich（読みの多い観測を絞る）を合わせた、seq[j] を観測するときの候補の数など（どちらもなければ null）
export function beamAt(
  options: OfflineOptions,
  seq: readonly Observation[],
  j: number,
  back = false,
  hyps?: readonly Hypothesis[],
): { beamWidth: number; deepHyps: number; maxMovesPerStep: number } | null {
  const useThin = !!options.thin && (!back || options.thin.backward !== false);
  const rich = options.rich && (back ? options.rich.backward !== false : !!options.rich.forward) ? options.rich : null;
  if (!useThin && !rich) return null;
  const base = {
    beamWidth: options.decoder.beamWidth ?? DEFAULT_DECODER.beamWidth,
    deepHyps: options.decoder.deepHyps ?? DEFAULT_DECODER.deepHyps,
    maxMovesPerStep: options.decoder.maxMovesPerStep ?? DEFAULT_DECODER.maxMovesPerStep,
  };
  const r = useThin ? thinAt(options, seq, j, back, hyps) : base;
  if (rich && r.beamWidth === base.beamWidth && r.deepHyps === base.deepHyps && idsOf(seq[j]) >= rich.minIds)
    return { ...base, beamWidth: Math.min(base.beamWidth, rich.beamWidth), deepHyps: Math.min(base.deepHyps, rich.deepHyps) };
  return r;
}

// seq[j] を観測するときの候補の数・深く探す仮説の数・1 観測の手の数（seq は時刻の順。後ろ向きは reversedObservations の順で back を true）。
// hyps: その観測の前の候補（crowd を見るとき）。読みの量・間・候補の詰まり具合だけで決まり、計算時間には頼らない
export function thinAt(
  options: OfflineOptions,
  seq: readonly Observation[],
  j: number,
  back = false,
  hyps?: readonly Hypothesis[],
): { beamWidth: number; deepHyps: number; maxMovesPerStep: number } {
  const th = options.thin!;
  const base = {
    beamWidth: options.decoder.beamWidth ?? DEFAULT_DECODER.beamWidth,
    deepHyps: options.decoder.deepHyps ?? DEFAULT_DECODER.deepHyps,
    maxMovesPerStep: options.decoder.maxMovesPerStep ?? DEFAULT_DECODER.maxMovesPerStep,
  };
  const wide = () => ({
    beamWidth: Math.max(base.beamWidth, back ? (th.backBeamWidth ?? th.beamWidth) : th.beamWidth),
    deepHyps: Math.max(base.deepHyps, back ? (th.backDeepHyps ?? th.deepHyps) : th.deepHyps),
    maxMovesPerStep: Math.max(base.maxMovesPerStep, th.maxMoves ?? 0),
  });
  if (th.crowd !== undefined && hyps?.length) {
    const c0 = hyps[0].cost;
    let n = 0;
    for (const h of hyps) if (h.cost <= c0 + 1) n++;
    if (n >= th.crowd) return wide();
  }
  for (let i = j; i >= 0 && Math.abs(seq[j].t - seq[i].t) <= th.holdMs; i--) {
    const gap = i > 0 ? Math.abs(seq[i].t - seq[i - 1].t) : 0;
    if (idsOf(seq[i]) <= th.maxIds || gap >= th.gapMs) return wide();
  }
  return base;
}

export interface OfflineResult {
  moves: DecodedMove[];
  method: "meet" | "bridge" | "backward" | "forward-finish" | "forward";
  // method が backward のとき: 後ろ向きにたどり着いた始まりの状態（渡された始まりの状態とは違う: スクランブルを間違えて回していた）
  startState?: CubeState;
  // 終わりに届かなかったとき: 後ろ向きが終わりから追えていた分の手順（時刻の順。タイムの終わりを決めるのに使う）
  tail?: DecodedMove[];
  meetAt: number; // つないだ観測の番号（meet のとき）
  cost: number;
  reachedEnd: boolean;
  knownPll?: boolean; // method が bridge のとき: 隠れた最後の PLL を覚えた手順でつないだ（OfflineOptions.knownPll）
  timedOut?: boolean; // 時間・量の上限（deadline・maxEvals）で打ち切った（後ろ向きを途中でやめてつないだ meet にも付く）
  // OfflineOptions.defer で橋渡しの前に返したとき: 続き（橋渡し・前向きを補う・届かない）を実行して、defer なしと同じ結果を返す
  resume?: () => OfflineResult;
  // 調査用: meet のとき、つないだ所より後の観測で後ろ向きの最良の仮説が観測と合わなかった（矛盾 LOST_COST 以上）観測の時刻
  backLostT?: number[];
}

interface Snapshot {
  hyps: Hypothesis[];
  offset: number;
}
const NO_SNAPSHOT: Snapshot = { hyps: [], offset: Infinity }; // 後ろ向きを打ち切った先の観測
// 後ろ向きの打ち切り: 前向き・後ろ向きの一番安い仮説のコストの和が、見つかっているつなぎ方のコストをこれだけ超えたら
// （観測 10 個分ほどの見失い。1 マスの矛盾 1.5・見失った観測は 3 以上）
const STOP_MARGIN = 30;

function listOf(h: Hypothesis): DecodedMove[] {
  const out: DecodedMove[] = [];
  for (let n = h.tail; n; n = n.prev) out.push({ move: n.move, t0: n.t0, t: n.t, orient: n.orient, ...(n.inferred ? { inferred: true } : {}) });
  return out.reverse();
}

// 状態と姿勢を 1 つの数にする（状態のハッシュ 48bit + 姿勢 5bit。文字列にすると後ろ向きの時間の 1 割ほどかかった）。つなぐ所では状態も確かめる
function key(h: Hypothesis): number {
  const [a, b] = hashState(h.state);
  return (a * 0x10000 + (b & 0xffff)) * 32 + h.orient;
}

// 時間を逆にした観測の並び（k 番目の観測を、逆向きでは N-1-k 番目に）
export function reversedObservations(obs: Observation[], lastT: number): Observation[] {
  const n = obs.length;
  const out: Observation[] = [];
  for (let j = 0; j < n; j++) {
    const k = n - 1 - j;
    const next = obs[k + 1];
    // 観測 k の見え方が続いていた終わり = 次の観測の tPrevEnd。逆向きでは、その時刻が「見え始め」になる
    const t = next ? -next.tPrevEnd : -lastT;
    const tPrevEnd = next ? -next.t : -lastT;
    // 層の回転の手がかりは、次の観測（逆向きでは、この観測に着くまでの手）のものを逆向きに
    const turns = next?.turns?.map((h) => ({ slot: h.slot, quarters: h.quarters === null ? null : (4 - h.quarters) % 4 }));
    out.push({ ...obs[k], t, tPrevEnd: Math.min(tPrevEnd, t), turns });
  }
  return out;
}

// 前向きの再構成を、観測が出るたびに進めておく（精密解析はソルブ中から観測を出すので、止めた後は後ろ向きとつなぐだけで済む）。
// 観測は追加した後で書き換わらないこと。decodeOffline に渡すと、同じ観測をすべて通してあればそれを使う
export class OfflineForward {
  readonly fwd: MoveDecoder;
  readonly F: Snapshot[] = [];
  private seen: Observation[] = [];
  constructor(
    readonly start: CubeState,
    readonly options: OfflineOptions = DEFAULT_OFFLINE,
  ) {
    this.fwd = new MoveDecoder(start, options.decoder);
  }
  feed(o: Observation): void {
    if (!o.faces.length) return;
    this.seen.push(o);
    const bw = beamAt(this.options, this.seen, this.seen.length - 1, false, this.fwd.hypotheses());
    if (bw) this.fwd.setOptions(bw);
    this.fwd.observe(o);
    this.F.push({ hyps: [...this.fwd.hypotheses()], offset: this.fwd.costOffset });
  }
  // valid と同じ観測をすべて通したか（options を渡せば、候補の広げ方 thin も同じか）
  covers(valid: Observation[], start: CubeState, options?: OfflineOptions): boolean {
    if (options && JSON.stringify(options.thin ?? null) !== JSON.stringify(this.options.thin ?? null)) return false;
    // rich は前向きを絞るときだけ前向きの答えを変える
    const fwdRich = (o: OfflineOptions) => (o.rich?.forward ? o.rich : null);
    if (options && JSON.stringify(fwdRich(options)) !== JSON.stringify(fwdRich(this.options))) return false;
    return statesEqual(start, this.start) && valid.length === this.seen.length && valid.every((o, i) => o === this.seen[i]);
  }
}

export function decodeOffline(obs: Observation[], start: CubeState, end: CubeState | null, lastT: number, options: OfflineOptions = DEFAULT_OFFLINE, pre?: OfflineForward): OfflineResult {
  const valid = obs.filter((o) => o.faces.length);
  const st = options.stats;
  let clock = performance.now();
  const lap = (k: "fwdMs" | "backMs" | "bridgeMs" | "finishMs") => {
    if (!st) return;
    const now = performance.now();
    st[k] += now - clock;
    clock = now;
  };
  let fwd: MoveDecoder;
  let F: Snapshot[];
  let fwdEvals = 0; // ここで進めた前向きの評価した候補の数
  let bwd: MoveDecoder | null = null;
  // 時間・量の上限を過ぎたか
  const over = () => (options.deadline !== undefined && performance.now() > options.deadline) || (options.maxEvals !== undefined && fwdEvals + (bwd?.totalExpanded ?? 0) > options.maxEvals);
  // 探す所の上限（searchDeadline・searchEvals）を過ぎたか
  const searchOver = () => (options.searchDeadline !== undefined && performance.now() > options.searchDeadline) || (options.searchEvals !== undefined && fwdEvals + (bwd?.totalExpanded ?? 0) > options.searchEvals);
  if (pre?.covers(valid, start, options)) {
    fwd = pre.fwd;
    F = pre.F;
  } else {
    const p = new OfflineForward(start, options);
    for (const o of valid) {
      p.feed(o);
      fwdEvals = p.fwd.totalExpanded;
      options.onSearch?.({ dir: "f", t: o.t, hyps: p.F[p.F.length - 1].hyps });
      if (over() || searchOver()) {
        if (st) {
          st.fwdEvals = fwdEvals;
          if (!over()) st.searchCut = "fwd";
        }
        return { moves: p.fwd.bestMoves(), method: "forward", meetAt: -1, cost: p.fwd.costOffset, reachedEnd: false, timedOut: true };
      }
    }
    fwd = p.fwd;
    F = p.F;
  }
  if (st) st.fwdEvals = fwdEvals;
  lap("fwdMs");
  const forwardBest = (): OfflineResult => {
    const moves = fwd.bestMoves();
    return { moves, method: "forward", meetAt: -1, cost: fwd.costOffset, reachedEnd: end ? statesEqual(fwd.best().state, end) : true };
  };
  if (!end || !valid.length) return forwardBest();

  bwd = new MoveDecoder(end, options.backDeepAlways === undefined ? options.decoder : { ...options.decoder, deepAlways: options.backDeepAlways });
  bwd.prior = fwd.prior;
  const rev = reversedObservations(valid, lastT);
  const B: Snapshot[] = new Array(valid.length).fill(NO_SNAPSHOT);
  // 後ろ向きに 1 観測ずつ進めながらつなぐ: 観測 k の時点で同じ状態・姿勢の仮説（観測 k のコストは両方に入っているので 1 回引く）。
  // 合計のコストが最小の所（同じなら早い観測）
  let best: { cost: number; k: number; f: Hypothesis; b: Hypothesis } | null = null;
  const backDeadline = Math.min(performance.now() + (options.backwardMs ?? Infinity), options.deadline ?? Infinity);
  let cut = false; // deadline で後ろ向きを途中でやめた
  // earlyBridge: 前向きが見失い始めた所の ms 前（後ろ向きも見失っていて、それより前の観測に入ったら一度だけ）
  let earlyAt = Number.NEGATIVE_INFINITY;
  if (options.earlyBridge && options.bridge !== false) {
    const k = lostFromAt(F, 0, 1);
    if (k >= 0) earlyAt = valid[k].t - options.earlyBridge.ms;
  }
  // knownPll: 前向きの仮説がどれも終わりの状態でないときだけ（ふつうにつながるソルブでは何もしない）
  const known = options.knownPll && options.bridge !== false && !F[F.length - 1].hyps.some((h) => statesEqual(h.state, end)) ? lastPll(F, valid, end) : null;
  let lostFrom = Number.NaN; // 後ろ向きが見失い続けている区間の始まり（時刻。逆向きに進むので、そこから時刻が下がっていく）
  let lostN = 0;
  for (let j = 0; j < rev.length; j++) {
    const k = valid.length - 1 - j;
    options.tick?.();
    if (performance.now() > backDeadline || over() || (options.backwardEvals !== undefined && bwd.totalExpanded > options.backwardEvals)) {
      cut = over();
      break;
    }
    if (searchOver()) {
      if (st) st.searchCut = "back";
      break;
    }
    if (known && !best && valid[k].t < valid[known.at].t - KNOWN_PLL_WAIT_MS) {
      lap("backMs");
      if (st) st.knownPll = true;
      return { moves: [...listOf(known.from), ...known.moves.map((m) => ({ ...m, inferred: true }))], method: "bridge", knownPll: true, meetAt: known.at, cost: known.cost, reachedEnd: true };
    }
    // 後ろ向きがまだ合っている間は試さない: 前向きが別の道に入ってから見失うまでに間があることがあり、待てばその手前でつながる
    if (!best && valid[k].t < earlyAt && lostFromAt(B, valid.length - 1, -1) >= 0) {
      earlyAt = Number.NEGATIVE_INFINITY;
      if (options.earlyBridge!.enough < 0) break; // 橋渡しは試さず、ここで後ろ向きをやめる（候補を増やしてやり直す: refine.ts）
      options.onSearch?.({ dir: "bridge" });
      const early = bridge(F, B, valid, options.tick, options.deadline, options.bridgeSteps, st);
      if (early && early.moves.filter((m) => m.inferred).length <= options.earlyBridge!.enough) {
        lap("backMs");
        if (st) st.earlyBridge = true;
        return early;
      }
    }
    const bw = beamAt(options, rev, j, true, bwd.hypotheses());
    if (bw) bwd.setOptions(bw);
    bwd.observe(rev[j]);
    B[k] = { hyps: [...bwd.hypotheses()], offset: bwd.costOffset };
    const fm = new Map<number, Hypothesis>();
    for (const h of F[k].hyps) {
      const kk = key(h);
      const prev = fm.get(kk);
      if (!prev || h.cost < prev.cost) fm.set(kk, h);
    }
    for (const b of B[k].hyps) {
      const f = fm.get(key(b));
      if (!f || !statesEqual(f.state, b.state)) continue;
      const cost = f.cost + F[k].offset + b.cost + B[k].offset - f.obsCost;
      if (!best || cost < best.cost || (cost === best.cost && k < best.k)) best = { cost, k, f, b };
    }
    options.onSearch?.({ dir: "b", t: valid[k].t, hyps: B[k].hyps, meetT: best ? valid[best.k].t : null });
    // つながる所が見つかっていて、ここでつないでもそれよりずっと高くつく（後ろ向きが見失っている）なら、後ろ向きを打ち切る。
    // 見失った後ろ向きは観測ごとに矛盾を払い続け、候補も深く探すので遅い: 実物のソルブ（観測 309）で、後ろ向きは終わりの 60 観測の
    // 後ずっと見失ったまま残りの 250 観測を探していた（解き直しの時間のほとんど）
    if (st) st.backStop = k;
    if (best && F[k].offset + B[k].offset > best.cost + STOP_MARGIN) break;
    if (options.backLostMs !== undefined && !best) {
      if ((B[k].hyps[0]?.obsCost ?? Infinity) >= LOST_COST) {
        if (!lostN++) lostFrom = valid[k].t;
        if (lostN >= 4 && lostFrom - valid[k].t >= options.backLostMs) {
          if (st) st.backLost = true;
          break;
        }
      } else lostN = 0;
    }
  }
  lap("backMs");
  if (st) st.backEvals = bwd.totalExpanded;
  if (best) {
    const head = listOf(best.f);
    // 後ろ向きの手は、逆の手を逆の順に。時刻も反転する
    const tail = listOf(best.b)
      .reverse()
      .map((m) => ({ ...m, move: inverseMove(m.move), t0: -m.t, t: -(m.t0 ?? m.t) }));
    const backLostT: number[] = [];
    for (let k = best.k; k < valid.length; k++) if (B[k] !== NO_SNAPSHOT && (B[k].hyps[0]?.obsCost ?? 0) >= LOST_COST) backLostT.push(valid[k].t);
    return { moves: [...head, ...tail], method: "meet", meetAt: best.k, cost: best.cost, reachedEnd: true, backLostT, ...(cut ? { timedOut: true } : {}) };
  }
  // つながらない（前後どちらも、隠れていた同じ区間で見失った）: 隠れる前の前向きの仮説と、隠れた後の後ろ向きの仮説を、
  // 短い手順（最大 6 手）でつなぐ。途中の手は直接見えていないので inferred
  // 後ろ向きの手は、逆の手を逆の順に。時刻も反転する
  const backMoves = (b: Hypothesis) =>
    listOf(b)
      .reverse()
      .map((m) => ({ ...m, move: inverseMove(m.move), t0: -m.t, t: -(m.t0 ?? m.t) }));
  // 後ろ向きだけで最初の観測まで追えていた: 始まりの状態が渡されたものと違う（スクランブルを間違えて回した・案内と違う状態から
  // 始めた）。前向きは最初から合わず、どこでもつながらないが、完成から後ろ向きにたどった手順はソルブの全部になっている。
  // 見失い（矛盾 LOST_COST 以上の観測が 4 つ続く）がどこにもないこと
  const lostAt = (k: number) => (B[k].hyps[0]?.obsCost ?? Infinity) >= LOST_COST;
  let lostRun = false;
  for (let k = 0; k + 3 < valid.length && !lostRun; k++) lostRun = lostAt(k) && lostAt(k + 1) && lostAt(k + 2) && lostAt(k + 3);
  // 画質が悪いと、後ろ向きが途中で別の道に入ったまま最初の観測まで着き、違う始まりの状態を返すことがある（1.5Mbps の実物のソルブ 2 本で、
  // 確定の手が 110 手ほど正解と違った）: startCheck で回し始める前の読みと照らす
  const b0 = B[0].hyps[0];
  if (b0 && valid.length >= 8 && !lostRun && !lostAt(0)) {
    const moves = backMoves(b0);
    const until = moves.length ? (moves[0].t0 ?? moves[0].t) : Number.POSITIVE_INFINITY;
    if (!options.startCheck || options.startCheck(b0.state, until)) return { moves, method: "backward", meetAt: -1, cost: b0.cost + B[0].offset, reachedEnd: true, startState: Uint8Array.from(b0.state) };
  }
  // 前後どちらも、隠れていた同じ区間で見失った: 隠れる前の前向きの仮説と、隠れた後の後ろ向きの仮説を短い手順でつなぐ
  const late = over;
  // 後ろ向きが終わりから続けて追えていた所までの手順
  const tailOf = (): { tail?: DecodedMove[] } => {
    let kT = valid.length;
    while (kT > 0 && !lostAt(kT - 1)) kT--;
    const tb = kT < valid.length ? B[kT].hyps[0] : undefined;
    return tb ? { tail: backMoves(tb) } : {};
  };
  const endState: CubeState = end;
  const fallback = (): OfflineResult => {
    options.onSearch?.({ dir: "bridge" });
    const bridged = options.bridge === false || late() ? null : bridge(F, B, valid, options.tick, options.deadline, options.bridgeSteps, st);
    lap("bridgeMs");
    if (bridged) return bridged;
    // それでもつながらない: 前向きの結果を、終わりの状態にたどり着くよう補う
    options.onSearch?.({ dir: "finish" });
    const fixed = late() ? null : finishDeep(fwd, endState, lastT, options.tick);
    lap("finishMs");
    if (fixed) return { moves: fixed, method: "forward-finish", meetAt: -1, cost: fwd.costOffset, reachedEnd: true };
    // 届かない: 後ろ向きが終わりから続けて追えていた所までの手順を付ける（タイムの終わりは決められる）
    return { ...forwardBest(), ...tailOf(), ...(late() ? { timedOut: true } : {}) };
  };
  if (options.defer) {
    let done: OfflineResult | null = null;
    const resume = () => {
      if (!done) {
        clock = performance.now();
        done = fallback();
      }
      return done;
    };
    return { ...forwardBest(), ...tailOf(), reachedEnd: false, resume };
  }
  return fallback();
}

// 前向きの有力な仮説から、終わりの状態に届く手を足す（2 手で届かなければ 3 手・4 手まで。足した手は inferred）。
// 時間がかかってもよいので、つながらないまま結果を出さないより、見えなかった手を足して完成までつなぐ
export function finishDeep(dec: MoveDecoder, end: CubeState, t: number, tick?: () => void): DecodedMove[] | null {
  for (const depth of [2, 3, 4]) {
    tick?.();
    const r = dec.finish(end, t, depth, depth > 2 ? 4 : 6);
    if (r) return r;
  }
  return null;
}

// ---- 隠れた区間の橋渡し ----

// 起点の状態から DEPTH 手以内で届く状態（同じ面の連続・反対面の並べ替えは片方だけ）。状態のハッシュの昇順に並べ、
// 手順は 1 つの数（19 進で 1 手ずつ、手 + 1）にして持つ（配列やオブジェクトを状態の数だけ作るとメモリが膨らむ）
interface Reach {
  keys: Float64Array;
  codes: Uint16Array;
}

const pathLength = (code: number): number => {
  let n = 0;
  for (; code > 0; code = Math.floor(code / 19)) n++;
  return n;
};
const pathOf = (code: number): number[] => {
  const out: number[] = [];
  for (; code > 0; code = Math.floor(code / 19)) out.push((code % 19) - 1);
  return out.reverse();
};

function reachable(start: Uint8Array, depth: number): Reach {
  const best = new Map<number, number>(); // 状態 → 一番短い手順
  const lens = new Map<number, number>();
  const visit = (s: Uint8Array, code: number, len: number, last: number) => {
    const k = hash53(s);
    const prev = lens.get(k);
    if (prev === undefined || prev > len) {
      best.set(k, code);
      lens.set(k, len);
    }
    if (len >= depth) return;
    const next = new Uint8Array(54);
    for (let m = 0; m < NUM_MOVES; m++) {
      if (redundantAfter(last, m)) continue;
      const p = MOVE_SRC[m];
      for (let i = 0; i < 54; i++) next[i] = s[p[i]];
      visit(next, code * 19 + m + 1, len + 1, m);
    }
  };
  visit(start, 0, 0, -1);
  const keys = Float64Array.from(best.keys()).sort();
  const codes = new Uint16Array(keys.length);
  for (let i = 0; i < keys.length; i++) codes[i] = best.get(keys[i])!;
  return { keys, codes };
}

// 観測 1 つの上位の仮説から DEPTH 手で届く状態の表（ハッシュの昇順。同じ状態なら仮説のコスト + 手数が小さい方）
interface Table {
  keys: Float64Array;
  cost: Float64Array; // 仮説のコスト + 観測のオフセット + 手数
  hyp: Uint8Array; // 上位の何番目の仮説か
  code: Uint16Array;
}

function tableOf(snap: Snapshot, top: number, reachOf: (s: Uint8Array) => Reach): Table {
  const hyps = snap.hyps.slice(0, top);
  const rs = hyps.map((h) => reachOf(h.state));
  const total = rs.reduce((a, r) => a + r.keys.length, 0);
  const t: Table = { keys: new Float64Array(total), cost: new Float64Array(total), hyp: new Uint8Array(total), code: new Uint16Array(total) };
  // 仮説ごとの昇順の並びを 1 本にまとめる（いちばん小さい先頭を選び続ける）
  const at = new Int32Array(rs.length);
  let n = 0;
  for (;;) {
    let pick = -1;
    let key = Infinity;
    for (let i = 0; i < rs.length; i++) {
      if (at[i] < rs[i].keys.length && rs[i].keys[at[i]] < key) {
        key = rs[i].keys[at[i]];
        pick = i;
      }
    }
    if (pick < 0) break;
    const code = rs[pick].codes[at[pick]++];
    const cost = hyps[pick].cost + snap.offset + pathLength(code);
    if (n > 0 && t.keys[n - 1] === key) {
      if (cost < t.cost[n - 1]) {
        t.cost[n - 1] = cost;
        t.hyp[n - 1] = pick;
        t.code[n - 1] = code;
      }
      continue;
    }
    t.keys[n] = key;
    t.cost[n] = cost;
    t.hyp[n] = pick;
    t.code[n] = code;
    n++;
  }
  return { keys: t.keys.subarray(0, n), cost: t.cost.subarray(0, n), hyp: t.hyp.subarray(0, n), code: t.code.subarray(0, n) };
}

// 隠れる前の前向きの上位と隠れた後の後ろ向きの上位を、3 手 + 3 手で届く状態の突き合わせでつなぐ（間が 10 観測まで。
// 間の短い方を優先し、同じ間ならコストの小さい方）。表は前向きの直近 10 観測分と、後ろ向きの 1 観測分だけを持つ
// （以前は全観測の表を持ち続け、観測が数百あると数 GB になって iPhone でタブごと落ちた）。届く状態は状態ごとに覚えておく（直近の分だけ）。
// 探すのは、まず前向きが観測と合わなくなった所と後ろ向きが合わなくなった所の間（隠れていた区間の前後）。見つからなければ残りを、
// 時間の上限（BRIDGE_MS）まで
const BRIDGE_MS = 10000; // 結果を出すことを優先して長めに（表は直近の分だけなのでメモリは増えない）。この間も tick で「動いている」と知らせる
const KNOWN_PLL_WAIT_MS = 1000; // knownPll: 後ろ向きが PLL の前をこれだけ過ぎてもつながらなければ、覚えた手順の答えにする（つながる方が良い）
const LOST_COST = 3; // 観測の矛盾がこれ以上の観測が、続く LOST_WINDOW の観測のうち LOST_COUNT 個あれば見失っている（別の道に入っても、
// 読みの少ない観測は合ってしまうので、続けてとは限らない。正しい道の上では 100 観測に 1 つほど）
const LOST_COUNT = 3;
const LOST_WINDOW = 12;

// S が from から dir の向きに見失い始めた観測（なければ −1）。まだ進んでいない観測（NO_SNAPSHOT）で終わり
function lostFromAt(S: readonly Snapshot[], from: number, dir: 1 | -1): number {
  const at: number[] = [];
  for (let k = from; k >= 0 && k < S.length && S[k] !== NO_SNAPSHOT; k += dir) {
    if ((S[k].hyps[0]?.obsCost ?? Infinity) < LOST_COST) continue;
    at.push(k);
    if (at.length >= LOST_COUNT && Math.abs(k - at[at.length - LOST_COUNT]) < LOST_WINDOW) return at[at.length - LOST_COUNT];
  }
  return -1;
}

function bridge(F: Snapshot[], B: Snapshot[], obs: Observation[], tick?: () => void, until = Number.POSITIVE_INFINITY, maxSteps = Number.POSITIVE_INFINITY, st?: OfflineStats): OfflineResult | null {
  const N = obs.length;
  const TOP = 16;
  const DEPTH = 3;
  const GAP = 10;
  const deadline = Math.min(performance.now() + BRIDGE_MS, until);
  let steps = 0; // 調べた観測の数（後ろ向きの仮説のある観測）
  const cache = new Map<number, Reach>();
  const reachOf = (s: Uint8Array): Reach => {
    const h = hash53(s);
    let r = cache.get(h);
    if (r) {
      cache.delete(h);
      cache.set(h, r); // 最近使ったものを後ろへ
      return r;
    }
    r = reachable(s, DEPTH);
    cache.set(h, r);
    if (cache.size > 96) cache.delete(cache.keys().next().value!);
    return r;
  };
  type Best = { gap: number; cost: number; k1: number; k2: number; fi: number; fc: number; bi: number; bc: number };
  let best = null as Best | null;
  // k2 が lo..hi の範囲を探す
  const scan = (lo: number, hi: number) => {
    // 前向きの表は使うときに作り、直近 GAP 観測分だけ持つ（後ろ向きの仮説がない観測では作らない: 結果は同じ）
    const window = new Map<number, Table>();
    const fTable = (k: number) => {
      let t = window.get(k);
      if (!t) window.set(k, (t = tableOf(F[k], TOP, reachOf)));
      return t;
    };
    for (let k2 = Math.max(1, lo); k2 <= Math.min(hi, N - 1); k2++) {
      tick?.();
      if (performance.now() > deadline) return;
      for (const k of window.keys()) if (k < k2 - GAP) window.delete(k);
      if (!B[k2].hyps.length) continue;
      if (steps >= maxSteps) return;
      steps++;
      if (st) st.bridgeSteps = steps;
      const bt = tableOf(B[k2], TOP, reachOf);
      for (let k1 = k2 - 1; k1 >= Math.max(0, k2 - GAP); k1--) {
        const gap = k2 - k1;
        if (best && gap > best.gap) break;
        const ft = fTable(k1);
        // 2 つの昇順の並びの突き合わせ
        let i = 0;
        let j = 0;
        while (i < ft.keys.length && j < bt.keys.length) {
          const a = ft.keys[i];
          const b = bt.keys[j];
          if (a < b) i++;
          else if (a > b) j++;
          else {
            // 前向き: 仮説 f から f の手順、そこから b の手順の逆を逆順に、で b に着く（どちらの表のコストもオフセット込み）
            const cost = ft.cost[i] + bt.cost[j];
            if (!best || gap < best.gap || cost < best.cost) best = { gap, cost, k1, k2, fi: ft.hyp[i], fc: ft.code[i], bi: bt.hyp[j], bc: bt.code[j] };
            i++;
            j++;
          }
        }
      }
    }
  };
  const kA = lostFromAt(F, 0, 1); // 前向きが見失い始めた観測
  const kB = lostFromAt(B, N - 1, -1); // 後ろ向きが（時間を戻る向きに）見失い始めた観測
  if (kA >= 0 && kB >= 0) {
    const lo = Math.max(1, Math.min(kA, kB) - GAP);
    const hi = Math.min(N - 1, Math.max(kA, kB) + GAP);
    scan(lo, hi);
    if (!best) scan(1, lo + GAP);
    if (!best) scan(hi - GAP, N - 1);
  } else scan(1, N - 1);
  if (!best) return null;
  const { k1, k2 } = best;
  const f = F[k1].hyps[best.fi];
  const b = B[k2].hyps[best.bi];
  const mid = [...pathOf(best.fc), ...pathOf(best.bc).reverse().map(inverseMove)];
  const head = listOf(f);
  // 橋渡しの手は、隠れていた区間（観測 k1 の後から観測 k2 まで）に等分して置く
  const ta = obs[k1].t;
  const tb = obs[k2].t;
  const middle: DecodedMove[] = mid.map((m, i) => ({ move: m, t0: ta + ((tb - ta) * i) / mid.length, t: ta + ((tb - ta) * (i + 1)) / mid.length, orient: f.orient, inferred: true }));
  const tail = listOf(b)
    .reverse()
    .map((m) => ({ ...m, move: inverseMove(m.move), t0: -m.t, t: -(m.t0 ?? m.t) }));
  return { moves: [...head, ...middle, ...tail], method: "bridge", meetAt: k1, cost: best.cost, reachedEnd: true };
}
