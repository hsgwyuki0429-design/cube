// ソルブ後の精密解析: 録画した全フレームを1枚ずつ、リアルタイムより重い設定で認識・追跡し直す。
// 手順と、各手の開始・終了時刻（フレームの記録から求めた、誤差はフレーム間隔の半分程度）を出す。
// OpenCV のオブジェクトは呼び出し側が渡すので、Worker でもテスト（Node）でも同じコードが動く。
import { type CubeState, OPPOSITE, applyMove, isSolved, moveFace, solvedState, statesEqual } from "../cube/model";
import { type EngineOptions, TrackerEngine } from "../track/engine";
import { SEEN_APART, type SeenApartOptions, mergeQuickRepeats, seenApart, separateMotions, simplifyMoves } from "../track/merge";
import { DEFAULT_DECODER } from "../track/decoder";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineOptions, type OfflineResult, type OfflineStats, type RichOptions, type SearchStep, THIN_LIGHT, THIN_OFFLINE, type ThinOptions, decodeOffline, finishDeep } from "../track/offline";
import type { FitsTo } from "./fitFeed";
import type { SearchStage, ShowRef } from "./showProtocol";
import { type DecodeOptions as PiecesDecodeOptions, decodePieces } from "../track/pieces/decode";
import { type SolveOptions as PiecesSolveOptions, solvePieces } from "../track/pieces/solve";
import { PERM, TOUCH, piecesOf } from "../track/pieces/model";
import { type TableOptions as PiecesTableOptions, buildTable } from "../track/pieces/table";
import { type SightFrame, sightFrame } from "../track/sight";
import { SureLog, type StartVerdict, judgeBackwardStart } from "../track/startCheck";
import { type LiveStop, STOP_AFTER_MS, STOP_BEFORE_MS, endSeen, stopCut } from "../track/stopCut";
import { edgeTiming } from "../track/timing";
import { slotsPlausible } from "../track/slotCheck";
import type { DecodedMove, TrackStatus } from "../track/types";
import type { Lab } from "./color";
import { type PatchFrame, facePatch, refineEnd, refineStart } from "./fineTiming";
import type { CV, PixelSource } from "./image";
import type { DecodeInfo } from "./videoDecoder";
import { answerMotion } from "../track/shape/answerMotion";
import { DEFAULT_MOTION, type MotionOptions, type MotionTrack, buildMotion } from "../track/shape/latticeMotion";
import { DEFAULT_REDO } from "../track/shape/layerRedo";
import type { MarkerObs } from "../track/shape/fit";
import { type LatticeOut, LatticeTracker, SWIFT_LATTICE } from "../track/shape/lattice";
import { type PairStep, turnsOf } from "../track/shape/layerPair";
import { type PairTime, fitUnseen, pairTimes } from "../track/shape/pairTimes";
import { movesFromTurns } from "../track/shape/turnMoves";
import { LatticeReader } from "../track/shape/latticeRead";
import { FitShow, type LiveFit } from "../track/shape/liveFit";
import { decodeLat, encodeLat } from "../track/shape/latticeWire";
import { DEFAULT_PIPELINE, type DetectedFace, type FrameResult, type PipelineConfig, frameReading, processFrame } from "./pipeline";
import { type FaceLayer, cellH, reconstructFaces } from "../aruco/cube";
import { stickerScheme } from "../aruco/codes";
import { gridReadFaces } from "../aruco/gridRead";
import { ARUCO_REFS as GRID_REFS } from "../aruco/palette";
import { BareReader } from "../aruco/bareRead";
import { STANDARD_DESIGN, type StickerDesign, designOf, standardSize } from "../aruco/design";
import type { Marker } from "../aruco/detect";
import { straightenAll } from "../track/shape/placement";
import { type DetectHint, detectHint, markersOf, shiftsOf, unreadOf } from "./arucoFrame";
import { type Mat3, applyH } from "./homography";

// 同じ面に同じ向きで続けた 2 手を分ける、間で層が止まっていた長さ（RefineInput.sameApart の既定。高い fps のときだけ）。目で読んだ正解（スロー 2 本）で 60・100 は同じ、200 は少し悪い
export const SAME_APART_MS = 100;
const FAST_GAP_MS = 10;
const CURVE_FACING = 0.5;
// timeByCurves のタイムの終わり: 最後の手の層の回転を答えの回し終わりの後これだけ（ms）見る・進みがこれ以上なら回り切った
const LAST_CURVE_MS = 300;
const LAST_CURVE_DONE = 0.8;
// 同じくタイムの始まり: 最初の手の回し始めがフレームから決まらなかったとき、その手の層の回転を答えの回し始めの前これだけ（ms）見る（firstCurveStart）
const FIRST_CURVE_MS = 300;
const FIRST_CURVE_FROM = 0.15; // 見え始めの進みがこれ以下（1/4 回しで 13°）なら、回し始めから見えている
const FIRST_CURVE_GAP_MS = 25; // 点の間がこれより空いたら、続きの回転と見ない
// 層がどこにも見えないまま次の手（交わる層）が始まった最初の手の回し始め: 次の手の回し始めのこれだけ前とみる（unseenFirstStart）。
// スマートキューブの 10 本で、200ms 以内に続いた交わる 2 手の間は中央 91ms・最初の手が見えなかった 4 本は 97〜147ms
const UNSEEN_LEAD_MS = 100;
const FIRST_CURVE_STILL_MS = 40; // 回転の前に、どの層も回っていない（マーカー 4 枚以上）フレームがこの間続いていること

export interface RefineInput {
  state: number[]; // 解析範囲の始まりの状態（スクランブル後）
  refs: Lab[];
  orients?: number[];
  from: number; // 解析する範囲（ms）
  to: number;
  startHint?: number; // 最初の手のおおよその時刻（リアルタイムの追跡から）。タイムの両端の画素を残す範囲を絞る
  engine?: Partial<EngineOptions>;
  pipeline?: Partial<PipelineConfig>;
  // タイムを測らない解析（フリー）: 画素のパッチは直近のこれだけ残す（長く続けてもメモリが増えないように）
  keepPatchesMs?: number;
  // 軽い検査で、前に精密に処理したフレームとマスの色が同じフレームを飛ばす（既定 true。下の「軽い検査」）
  gate?: boolean;
  // インスペクションの終わり（回し始めの少し前、ms）。録画全体を解析するとき（止まった後のやり直し）、これより前のフレームはソルブ中から
  // 進める解析と同じく間引く（vision.worker.ts の INSPECT_EVERY_MS）。インスペクションで回して見せている間を全部処理すると、持ち替えを
  // 手と読み違えて完成までつながらないことがあった（録画の画質の実物のソルブ 2 本）
  inspectUntil?: number;
  // ステッカーの動きの方程式（src/track/pieces）で先に解き直す（既定 false。比べるため）。完成までつながらなければ、これまでの解き直し
  // （decodeOffline）に戻す。docs/history.md の「ステッカーの動きの方程式による解き直し」。true・"and" = 区間を表の AND で解く版（solve.ts）、
  // "v1" = 最初の版（ビームで手を 1 つずつ足す: decode.ts。比べるため）
  pieces?: boolean | "and" | "v1";
  // 格子の追跡（src/track/shape/lattice.ts）の読みを、今の認識が面に置けなかった ID として足す（既定 false。比べるため: URL の ?lattice=1・
  // realVideo の REAL_LATTICE=1）。画像全体を別に検出するので 1 フレームが重くなる。"one": 検出は今の認識と同じもの（読みを二重にしない。
  // ID なしの四角は使わない。?lattice=one・REAL_LATTICE=one）
  // "only": 面を組まず、検出 → キューブ当てはめの読みだけで面を作る（設計メモの 1「面を先に組むのをやめる」。?lattice=only・REAL_LATTICE=only）
  lattice?: boolean | "one" | "only";
  // 見えた通りの 3D（motion）で、見えている層だけが短い時間で 90° 回ったのを「キューブ全体が回った」でなく「その層を回した」と決め直す
  // （案B: src/track/shape/layerRedo.ts。既定 true。false で前の通り: URL の ?layerredo=0）
  layerRedo?: boolean;
  // ID の読めない四角も渡したキューブ当てはめをもう 1 つ回し、見えた通りの 3D の材料だけに使う（案1。lattice "only"・Swift の読みの代わりの
  // simNative。読みと手順は四角なしの当てはめのまま。検出の設定に unread を足す）。四角を渡すと当てはめが見えている層だけの回転を「別の層が
  // 回った」と見ることが増えるので、案B は当てはめが層を回しているフレームも区間に入れる（RedoOptions.turnFrames）。録画を読むときは既定でオフ
  // （?latquads=1）。Swift の読み（fromNative）では Swift が 2 つ目の当てはめを回して送り（readStart の quads・latticeWire の motion。既定でオン、
  // ?latquads=0 で送らない）、false でなければ使う
  latticeQuads?: boolean;
  // 見えた通りの 3D（motion）を、答えの手順を読めたマーカーに直接合わせて作る（src/track/shape/answerMotion.ts）。false で、当てはめが見た
  // 層の回転から作る前の形（?answermotion=0。Swift の 2 つ目の当てはめもこのときだけ）
  answerMotion?: boolean;
  // 案2（ID なしの追従）: lattice "only" で、当てはめた格子の ID の読めなかったマスを画素で読み、読みに足す（四角ありの 3D の当てはめにも渡す）。
  // 試すときだけ（既定はオフ。realVideo の REAL_LATGRID=1）
  latticeGrid?: boolean;
  // 1 回目の解き直しで、読みが薄い観測（とその後しばらく）だけ候補の数・深く探す仮説の数を広げる（src/track/offline.ts の ThinOptions。
  // 省くか "light" は THIN_LIGHT（既定）、true は THIN_OFFLINE（URL の ?thin=1）、false は広げない（前の通り: ?thin=0）。オブジェクトは THIN_OFFLINE に上書き）
  thin?: boolean | "light" | Partial<ThinOptions>;
  // 読みの多い観測だけ、後ろ向き（止めた後の待ちのほとんど）の候補を絞る（OfflineOptions.rich。省くか true は RICH（既定）、
  // false は絞らない: 前の通り。URL の ?rich=0）。1 回目の解き直しだけで、つながらなければ候補を増やして 1 回目をやり直す（2 回目の深い解き直しは絞らない）
  // → docs/history.md の「止めた後の待ちを縮める（後ろ向きを絞る）」
  rich?: boolean | RichOptions;
  // false: 1 回目でつながらなくても 2 回目の深い解き直し（DEEP_DECODER）をしない（調査用: 比べるとき。省けば今まで通りする）
  deep?: boolean;
  // 2 回目の深い解き直しで評価してよい候補の数（前向き・後ろ向きの合計: src/track/offline.ts の maxEvals）。超えたら（後ろ向きを途中でやめて
  // つないだ答えも）2 回目の答えは使わず 1 回目の答えにする。時間ではなく量なので、同じ録画ならどの端末でも同じ答え。省けば今まで通り
  // （後ろ向き 60 秒・橋渡し 10 秒まで）
  deepEvals?: number;
  // false: 1 回目がつながらなかったとき、2 回目の前に 1 回目の橋渡し・前向きを補う所まで進める（前の順番。比べるため）。省けば、2 回目を
  // 先にして、2 回目が推定なしでつながれば 1 回目の続きは省く（答えは同じ: どちらにしても 2 回目を使う）
  defer?: boolean;
  // 1 回目が橋渡しで完成までつながり、橋渡しで足した手（推定）がこれ以下なら、2 回目の深い解き直しをしない（BRIDGE_ENOUGH）。
  // 1 回目の meet 以外の答えは確かめ（confirmCheck の all）で手が全部推定になるので、2 回目でも確定の手は増えない。false で前の通り
  bridgeEnough?: number | false;
  // 指で隠れた最後の PLL を、覚えた手順でつなぐ（src/track/lastPll.ts）。つなげたら 2 回目に入らない。false で前の通り（?knownpll=0）
  knownPll?: false;
  // 1 回目の meet 以外の答え（1 回目の bridge・2 回目の答え）の確定の手を確かめる（docs/history.md の「確かめを試す: 1 回目の meet 以外の答えの
  // 確定の手を推定にする」）。all（省いたとき）: その答えの確定の手を全部推定にする（時刻・手順・端の確かさは変えない）・fine: 1 回目の前向きの
  // 最良と同じ状態を通らない区間の確定の手だけ（比べる用）・off: 確かめない（前の通り。URL の ?confirmcheck=0）
  confirmCheck?: "all" | "fine" | "off";
  // 1 回目の meet の答えの、つないだ所より後ろ（後ろ向きの手）の確定の手のうち、後ろ向きの最良の仮説が観測と合わなかった観測（矛盾 3 以上が
  // run 個以上、gap ms 以内に並ぶ所）の前後 ms にかかる手を推定にする（時刻・手順・端の確かさは変えない。docs/history.md の「1 回目の meet の
  // 偽の確定（1×1）」）。省けば MEET_LOST（前後 1 秒。高い fps では highFpsMs = 0.3 秒）・off: しない（前の通り。URL の ?meetlost=0）
  meetLost?: { ms: number; run: number; gap?: number; highFpsMs?: number } | "off";
  // スロットがありえないフレーム（右と左・上と下が同時に見えた: src/track/slotCheck.ts の一部）を
  // 何も見えなかったとして渡す（面の中身は正しいのにキューブ全体の置き方を 1〜2 フレームだけ読み違え、後ろ向きが見失って推定の手になっていた →
  // docs/history.md の「追跡の作り直し」）。省けば確かめる・false: 前の通り（URL の ?slotcheck=0）
  slotCheck?: boolean;
  // 同じ面の 2 手の間の状態を観測がはっきり見ていたら、まとめずに別の手として残す（src/track/merge.ts の seenApart。L を 0.5 秒あけて
  // 2 回回したのを L2 1 手にしない）。省けば SEEN_APART・off: 前の通りまとめる（URL の ?seenapart=0）
  seenApart?: SeenApartOptions | "off";
  // 同じ面に同じ向きで続けた 2 手（D' D'）も、どちらも層が動いたのをフレームから見つけていて、間で層がこれ（ms）より長く止まっていれば
  // まとめない（src/track/merge.ts の separateMotions の sameMs）。省けば、高い fps（通したフレームの半分より多くが 10ms 未満の間隔）のとき
  // SAME_APART_MS、そうでなければ前の通り（打ち消し合う組だけ。60fps だと半回転の途中で止まって見え、1 回の U2 が 2 手に分かれる）。"off" で前の通り
  sameApart?: number | "off";
  // 答えの手（最初と最後を除く）の回し終わりを、見えた通りの 3D の材料で当てはめがその手の層の回転を見た所の終わりに、カメラを向いた面
  // （法線のカメラ向きの成分が CURVE_FACING より大きい）の手は回し始めもそこに直す。側面のマーカーが斜めにしか見えない面の手の時刻が
  // 数十〜数百 ms ずれていた。省けば高い fps のときだけ（Refiner.highFps）。false で直さない（?curvetiming=0）
  curveTiming?: boolean;
  // 手の時刻を、層の回しの読み（src/track/shape/layerPair.ts。Swift が送る）で見えた回し始めと回し終わりに直す（Refiner.timeByPair）。
  // 省けば、読みが届いていれば直す。false で直さない（?pairtiming=0）
  pairTiming?: boolean;
  // どの面を何回回したかを、層の回しの読みとの突き合わせで決める（src/track/shape/turnMoves.ts。回してすぐ戻した L L' を残し、U2 を 1 手か 2 手か決める）。
  // 手の時刻も突き合わせた回しから取り、見えた手は推定にしない。省けば、読みが届いていれば決める。そのとき、同じ役目の前の部品は使わない（手: seenApart・sameApart・
  // mergeQuickRepeats、時刻: 途中の手の curveTiming・firstCurveStart・opposite・layerOrder）。false で前の通り（?turnmoves=0）
  turnMoves?: boolean;
  // 交わる層の手を挟んで同じ層を 2 回回したとき、後の手の回し始めを間の手の回し終わりより前にしない（keepLayerOrder）。省けば直す。false で前の通り
  layerOrder?: boolean;
  // 2 回目の後ろ向きで評価してよい候補の数（src/track/offline.ts の backwardEvals。省けば DEEP_BACK_EVALS。Infinity で前の通り時間だけ）
  deepBackEvals?: number;
  // 2 回目の探す所（前向き・後ろ向き）の時間の上限（ms。省けば DEEP_MS。Infinity で上限なし）。過ぎたら橋渡し・前向きを補う所へ進む
  deepMs?: number;
  // 1 回目の解き直しで、2 手までで観測が説明できたときも 3〜4 手まで探す仮説の数（DecoderOptions.deepAlways）。省けば FIRST_DEEP_ALWAYS。
  // 0 で前の通り。試すときは URL の ?deepalways=16。2 回目（DEEP_DECODER）は変えない
  firstDeepAlways?: number;
  // 1 回目の後ろ向きだけの firstDeepAlways（省けば firstDeepAlways と同じ。比べるとき）
  firstDeepAlwaysBack?: number;
  // 2 回目の探す所の量の上限（前向きと後ろ向きで評価した候補の数の合計。省けば上限なし。調査用: 時間の上限と比べる）
  deepSearchEvals?: number;
  // 解き直し（1 回目・2 回目・止めた時刻での解き直し）の打ち切り（src/track/offline.ts の OfflineOptions の backLostMs・bridgeSteps。どちらも量:
  // 動画の時刻・観測の数）
  cap?: { backLostMs?: number; bridgeSteps?: number };
  piecesOptions?: { table?: Partial<PiecesTableOptions>; decode?: Partial<PiecesDecodeOptions>; solve?: Partial<PiecesSolveOptions> };
  // 検出を別の Worker に分ける（src/vision/detectPool.ts）。true はコア数から（poolSize。コアが少ない・Worker を作れないときは分けない）、
  // 数を渡すとその数（URL の ?refinepool=0・1・2）。省略時: 動画ファイルの解析は true、タイマーの解析は分けない（vision.worker.ts の Stream.par）
  parallel?: boolean | number;
  // ライブが揃ったと判断して止めた時刻（ms。at = 見え方の揃いが見え始めたフレーム: Solve.edges.stop の hold の始まり、until = 止めると
  // 決めたフレーム）。完成までつながったら、手順をこの時刻より前の最後の揃いで打ち切る（src/track/stopCut.ts。止めた後の手は数えない）。
  // 手動・GAN タイマーで止めたときは渡さない
  stop?: LiveStop;
  // 止めた後の画面に見せる知らせの送り先（src/vision/showFeed.ts。タイマーの解析だけ。解き方は変えない）
  show?: ShowRef;
  // フレームごとの当てはめたキューブの送り先（src/vision/fitFeed.ts。録画に重ねる線。タイマーの解析だけ。解き方は変えない）
  fitsTo?: FitsTo;
  // ソルブ中はライブの読みを使う（試すときだけ: URL の ?livefeed=1・2。タイマーの解析だけ）: 回し始め（stream-solving の時刻）から headMs の後は、
  // 録画のフレームを読まずに、ライブの Worker が読んだ結果（本体から stream-live で届く）をそのまま追跡に入れる。止めた時点で読み残しがなく、
  // 待ちは解き直しだけになる。頭の headMs は録画を読む（最初の手の時刻を画素で詰めるため）。終わりの手の時刻は画素で詰めない。
  // lagMs: 録画の読みが受け取った録画からこれ以上遅れていなければ録画も読み、同じ時刻のライブの読みを足す（merge。mergeLiveFaces）。遅れていれば
  // そのフレームはライブの読みだけ（?livefeed=2）。止めたら残りはライブの読みだけ
  // share: ライブが読んだフレーム（面があるもの）は録画を読まずにその読みとマーカー（キューブ当てはめも続ける）を使い、ライブが読まなかった・
  // 何も見えなかったフレームだけ録画を読む（佑樹さん「ライブで使ったところは二重で計らず、足りないところは普通に読む」）
  liveFeed?: { headMs: number; lagMs?: number; share?: boolean };
  // 全部 Swift の 240fps で読む（ネイティブのカメラのタイマーの既定）: 録画は読まず、Swift が読んだフレーム（マーカーとキューブ当てはめ:
  // 本体の stream-native → fromNative）だけで精密解析する。録画はやり直しの解析（読みが届かなかった・失敗した）と書き出しのために撮る
  native?: boolean;
  // 前向きの途中の状態を計測中のライブの 3D に出す（?nativelive=blend: src/ui/liveBlend.ts）ために、観測ごとの食い違いをためる。解き方は変えない
  forwardShow?: boolean;
}

// 精密解析の前向きの途中（Refiner.takeForward）: ここまでに分かった手順と、前に渡した後の観測ごとの、一番よい仮説の食い違い
export interface ForwardShow {
  t: number; // ここまでのフレームを読んだ（ms）
  moves: { move: number; t: number }[]; // 解析の始まりの状態から
  costs: { t: number; cost: number }[];
}

// 軽い検査: 全フレームを精密に処理する代わりに、前に精密に処理したフレーム（基準）の面の格子で、各マスの真ん中あたりの色を数点だけ測り
// （CHECK_POINTS × CHECK_POINTS 点の平均。1 フレーム 0.1ms 程度）、基準と同じなら飛ばす。層を回す・持ち替える・指が動く・キューブが
// 揺れて格子からずれると色が変わるので精密に処理する（迷ったら精密に。読み違えて飛ばすことはない向き）。
// 変わっていたら、取っておいた直前のフレーム（変わる前の最後の 1 枚。回し始めの時刻に要る）と、そのフレームを精密に処理し、
// その後 GATE_TAIL 枚も精密に処理する（回し終わりの時刻は、止まった後のフレームでも止まっていることを確かめる）。GATE_KEEP_MS ごとにも精密に
// （ライブ並みの認識を軽い検査にすると、精密な処理の 7 割ほどかかり、飛ばしても全体では遅くなった）
const GATE_KEEP_MS = 200;
const GATE_TAIL = 2;
const CHECK_POINTS = 5;
const CHECK_DIFF = 25; // マスの色（25 点の R・G・B の平均）の差の最大がこれより大きければ「変わった」（0..255）

interface CellSignature {
  faces: { H: Mat3; layer?: FaceLayer; rgb: Float32Array }[]; // 面ごとに 9 マス × RGB
}

function cellColors(img: PixelSource, H: Mat3, layer: FaceLayer | undefined): Float32Array | null {
  const out = new Float32Array(27);
  for (let cell = 0; cell < 9; cell++) {
    const Hc = cellH({ H, layer }, cell);
    const r = Math.floor(cell / 3);
    const c = cell % 3;
    let n = 0;
    for (let i = 0; i < CHECK_POINTS; i++)
      for (let j = 0; j < CHECK_POINTS; j++) {
        const [x, y] = applyH(Hc, c + 0.15 + (0.7 * (j + 0.5)) / CHECK_POINTS, r + 0.15 + (0.7 * (i + 0.5)) / CHECK_POINTS);
        const xi = Math.round(x);
        const yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) return null;
        const k = (yi * img.width + xi) * 4;
        out[cell * 3] += img.data[k];
        out[cell * 3 + 1] += img.data[k + 1];
        out[cell * 3 + 2] += img.data[k + 2];
        n++;
      }
    for (let k = 0; k < 3; k++) out[cell * 3 + k] /= n;
  }
  return out;
}

// 基準の格子のまま、マスの色を img で測り直す（並列のとき: 格子は最後に処理し終えたフレーム、色は最後に処理に回したフレーム）
function resample(img: PixelSource, sig: CellSignature): CellSignature | null {
  const faces: CellSignature["faces"] = [];
  for (const f of sig.faces) {
    const rgb = cellColors(img, f.H, f.layer);
    if (!rgb) return null;
    faces.push({ ...f, rgb });
  }
  return { faces };
}

// 精密に処理したフレームの面（3×3 の面だけ）の、マスの色の手がかり
function signatureOf(img: PixelSource, faces: { H: Mat3; held?: boolean; layer?: FaceLayer }[]): CellSignature | null {
  const out: CellSignature = { faces: [] };
  for (const f of faces) {
    if (f.held) continue;
    const rgb = cellColors(img, f.H, f.layer);
    if (!rgb) return null;
    out.faces.push({ H: f.H, layer: f.layer, rgb });
  }
  return out.faces.length ? out : null;
}

// img のマスの色が、基準 sig と同じか
export function sameCells(img: PixelSource, sig: CellSignature): boolean {
  for (const f of sig.faces) {
    const rgb = cellColors(img, f.H, f.layer);
    if (!rgb) return false;
    for (let k = 0; k < 27; k++) if (Math.abs(rgb[k] - f.rgb[k]) > CHECK_DIFF) return false;
  }
  return true;
}

export interface RefinedMove {
  move: number;
  orient: number;
  start: number; // 回し始め（ms）
  end: number; // 回し終わり（ms）
  inferred?: boolean;
  exact: boolean; // フレームから開始・終了を決められた
}

export interface RefineResult {
  moves: RefinedMove[];
  solved: boolean; // 最後に完成状態にたどり着いた
  start: number | null; // 最初の手の開始
  end: number | null; // 最後の手の終了
  frames: number;
  status: TrackStatus;
  inferred: number;
  forced: number; // 完成にたどり着くために最後に足した手の数（直接は見えていない）
  method?: string; // 再構成の方法（meet = 前後からつないだ / backward = 後ろ向きだけ / forward-finish / forward）
  // 始まりの状態が渡されたものと違っていた（スクランブルを間違えて回していた）: 完成から後ろ向きにたどり着いた始まりの状態。
  // moves はこの状態から完成まで
  startState?: number[];
  // 完成までつながらなかった（solved = false）が、終わりの時刻は後ろ向きに追えた最後の手から決めた（タイムは出せる）
  gapped?: boolean;
  // 「時刻が分からない」と「手が分からない」は別: 端の手が inferred でも、その層の動きがフレームから分かれば時刻は確か（edgeTiming）
  startUncertain: boolean; // 開始時刻をフレームから決められなかった（最初の手の層が見えない・解析の範囲より前に回し始めていた…）
  endUncertain: boolean; // 終了時刻をフレームから決められなかった
  startMoveInferred: boolean; // 最初の手がどの手か決まらなかった（inferred）
  endMoveInferred: boolean; // 最後の手がどの手か決まらなかった
  // 止めた時刻（RefineInput.stop）で手順を打ち切った（src/track/stopCut.ts）。how = prefix（手順の途中の揃いで切った）/ decode（止めると
  // 決めたフレームまでの観測で解き直した）、dropped = 止めた時刻より後に回し終わる手として外した手の数（まとめる前）。打ち切らなければ無い
  stopCut?: { how: "prefix" | "decode"; dropped: number };
  // 打ち切った最後の手の回し終わりをフレームから決められず、回し始めと止めた時刻の真ん中にした（近似。確定のまま）: その間の長さ（ms）
  endApproxMs?: number;
  raw?: { move: number; t0?: number; t: number; start: number; end: number; inferred?: boolean }[]; // まとめる前の手（調査用）
  motion?: MotionTrack; // 見えた通りの 3D 再生の材料（RefineInput.lattice のときだけ: src/track/shape/latticeMotion.ts）
  motionPending?: boolean; // motion は当てはめが見た傾きから作った仮のもの。本物は後から届く（Refiner.fullMotion・refine-motion）
  // 録画を復号した様子と、精密に処理したフレーム（refined）・軽い検査で飛ばしたフレーム（gated）の数（調査用。録画を解析した Worker が足す）
  // stream: ソルブ中から進めた解析のとき、回し始めの知らせ（solvingAt）・止めた知らせ（endAt）が届いたときに最後に来ていたフレームの時刻と、
  // 最後の間引きの境（fullFrom）。手元で同じフレームを同じように処理し直すため（tests/debug/realVideo.debug.test.ts）
  // native: Swift の読みで解析したとき（RefineInput.native）の届いた数・追跡に入れた数・最後の時刻（録画は読まないので decoded 0）
  decodeInfo?: DecodeInfo & { refined: number; gated: number; native?: { got: number; used: number; latest: number }; stream?: { solvingAt: number | null; endAt: number | null; fullFrom: number; liveFrom?: number; liveUsed?: number; liveMatched?: number; liveMerged?: number } };
  // 解き直しの段（調査用。開発用の書き出しの要約）: first = 1 回目の答え / deep-tried = 深い解き直しもしたが 1 回目を使った /
  // deep = 深い解き直し（DEEP_DECODER）の答え / pieces = ステッカーの動きの方程式（RefineInput.pieces）の答え
  decodeStage?: "first" | "deep-tried" | "deep" | "pieces";
  // 2 回目の前に先に出した結果（Refiner.result の onQuick）。完成までつながっていないことが多い（solved: false・gapped）
  quick?: boolean;
}

const EDGE_NOISE_MAX = 8; // 最初・最後の「それだけで打ち消し合う手の並び」として除く長さの上限
// まとめる前の端の手の観測が、まとめた後の端の手の時刻からこれより外なら、その手の時刻をフレームから決められないときタイムの端を不確かにする
const RAW_SLACK_MS = 100;

// インスペクション中（回し始めの判定より前）の手で、その後これより長く止まったものは、タイムの端にしない（下の isolatedLead）
export const EARLY_GAP_MS = 600;

// 最初の手のうち、インスペクション中（inspectUntil より前）に回し終わり、その後 EARLY_GAP_MS より長く次の手がないもの（の数）。
// 本当に回した手なら、その後止まっている間にリアルタイムが状態の変化を見て回し始めを判定する（startDetect: 350ms・2 観測）ので、
// 回し始めの判定より前に離れて残った手は、インスペクション中の読み違い（持ち替え）か、案内と違うスクランブルを最初の観測で
// 手として説明したもの（1.5Mbps の実物のソルブで、回し始めの 0.7 秒前の確定の L'。スクランブルを間違えた合成の動画で、最初の観測の
// 確定の 4 手）。タイムの端にすると、タイムがインスペクションの分だけ長くなる。回し始めの判定の少し前から続けて回した手（リアルタイムが
// 最初の手を取りこぼした）は、次の手まで止まらないので当てはまらない
export function isolatedLead(moves: readonly { start: number; end: number }[], inspectUntil: number, gapMs = EARLY_GAP_MS): number {
  let lead = 0;
  for (let i = 0; i + 1 < moves.length && moves[i].end < inspectUntil; i++) if (moves[i + 1].start - moves[i].end >= gapMs) lead = i + 1;
  return lead;
}

// 同じ層を、交わる層の手を挟んで 2 回回したとき（R' U' R'）、後の手の回し始めを探すと、間の手の間は層が止まって見えないので前の手の
// 回し始めまで遡ってしまう（版 116 の T パームで、2 つ目の R' が 1 つ目の R' と同じ時刻に始まり、3D の再生で R' R' U' の順に見えた）。
// 後の手の回し始めが、同じ面の前の手の回し終わりより前なら、間にある交わる層の手の回し終わりまで（後の手の回し終わりを越えない）。
// 最初の手（first より前）は動かさない（タイムの端）。直した手の数を返す
export function keepLayerOrder(moves: { move: number; start: number; end: number; inferred?: boolean }[], first = 0): number {
  let fixed = 0;
  for (let i = Math.max(1, first + 1); i < moves.length; i++) {
    const m = moves[i];
    if (m.inferred) continue;
    const face = moveFace(m.move);
    let cross = -Infinity;
    for (let j = i - 1; j >= first; j--) {
      const p = moves[j];
      if (p.inferred) continue;
      const f = moveFace(p.move);
      if (f === face) {
        if (cross > -Infinity && m.start <= p.end && cross > m.start) {
          m.start = Math.min(cross, m.end);
          fixed++;
        }
        break;
      }
      if (f % 3 !== face % 3) cross = Math.max(cross, p.end);
    }
  }
  return fixed;
}

// タイムの始まりの時刻をフレームから決められなかった最初の手は、回し始めの手がかり（t0）がインスペクション中の読みのもの（まとめた
// 手の前の方: 確定の L' と後の inferred の L2 が 1 つの L になったときの L' の t0）でありうる。不確かな開始はインスペクションの終わり
// （inspectUntil）より前にしない（タイマーは不確かな開始がリアルタイムより早いと解析の方を使う: タイムがインスペクションの分だけ延びる）
export function clampEarlyStart(start: number, end: number, exact: boolean, inspectUntil: number): number {
  if (exact || !(start < inspectUntil)) return start;
  return Math.min(end, inspectUntil);
}

// 止めた時刻で打ち切った最後の手の回し終わりを、回し始めとライブが揃いを見た時刻の間で決めるとき、その間の長さの上限
const STOP_END_SPAN_MS = 150;
// 止めると決めたフレームまでの観測で解き直すのは、止めた時刻のこれだけ前から（ソルブ全体を解き直すと Node で 8 秒ほど延びた）
const STOP_TAIL_MS = 3000;

// 後ろ向きだけでたどり着いた始まりの状態を照らすのは、その答えの最初の手のこれだけ前までのフレーム（回し始めの動きを含めない）
const START_GUARD_MS = 100;

// 層の回しの読みで見えた端の時刻が、今の答えからこれより離れていたら使わない
const PAIR_EDGE_MS = 200;

// 反対の面の層の動きを、タイムの端として採る範囲（それより離れた動きは別の手）
const OPPOSITE_WINDOW_MS = 250;

// 最初の版の設定（答えの確かめの値など）を表の AND 版にも渡す。調査用の onStep は版ごとに形が違うので除く
function withoutStep(o?: Partial<PiecesDecodeOptions>): Partial<Omit<PiecesDecodeOptions, "onStep">> {
  if (!o) return {};
  const { onStep: _, ...rest } = o;
  return rest;
}

// moves[from] から dir の向きに続く同じ軸の手のまとまりに、両方の面の手があるか
function bothFacesAt(moves: { move: number }[], from: number, dir: 1 | -1): boolean {
  const face = moveFace(moves[from].move);
  for (let i = from + dir; i >= 0 && i < moves.length; i += dir) {
    const f = moveFace(moves[i].move);
    if (f === OPPOSITE[face]) return true;
    if (f !== face) return false;
  }
  return false;
}

// 重い設定: 全フレームを処理するので、1回の観測で起きる手は少ないが、取りこぼしを探し直せるように。見失ったときの探し直しは
// 4 手まで（5 手は手順の木が 65 万節点になり、1 回でメモリを 100MB 近く使っていた。手順は decodeOffline が前後から解き直して決める
// ので、こちらの探し直しは結果にほとんど効かない）
export const REFINE_ENGINE: Partial<EngineOptions> = {
  decoder: { beamWidth: 64, maxMovesPerStep: 4, recoveryDepth: 4 },
  logMs: Infinity,
};

// 精密解析の認識の設定（RefineInput.pipeline で上書きできる）。二値化の窓はライブと同じ 3 通り（5〜15）、読めなかったマスは OpenCV で
// 読み直さずに格子で読む（src/aruco/gridRead.ts）。合成の 10 手 × 10 本（速い回し方）で、手順・タイムの端の誤差は窓 4 通り + 読み直しと
// 同じで、1 フレーム 67 → 42ms（読み直しが 1 フレームの 3 割、4 つ目の窓が 2 割）。1 フレームの色が正しく分かるマスは 65.5 → 64.2%
// （指で半分以上隠れたマスの読み直しの分。手順には効いていなかった）
export const REFINE_PIPELINE: Partial<PipelineConfig> = { arucoReread: 0, arucoGrid: true, arucoFineWindows: false };

// 解き直しの後ろ向きに使う時間の上限（src/track/offline.ts の backwardMs）。実物のソルブを本体の録画の画質（720p・2.5Mbps）にすると、後ろ向きが
// 見失ったまま全観測を探して Node で 8 秒（iPhone では 2〜3 倍）かかった。超えたら、そこまでの後ろ向きでつなぐ・橋渡しする
const BACKWARD_MS = 30000;
const NO_PIXELS = new Uint8Array(0);
const EMPTY_FRAME: FrameResult = { faces: [], quads: [] };
// 1 回目の解き直しで前後がつながらなかった（橋渡し・前向きを補った・届かない）ときの 2 回目: 同じ観測を、1 観測 4 手まで・候補 256 で
// 解き直す（観測は残っているのでフレームは処理し直さない）。録画の画質の実物のソルブで、1 回目は 6 手を推定でつなぐ・終わりを補うだけ
// だったものが、どちらも推定 0 手で完成までつながった（88 手は正解と同じ）。4 手まででも候補 64 では前向きが見失って悪くなる。
// Node で 15〜25 秒かかるので、1 回目でつながったときは使わない
// meetLost の既定: 後ろ向きが観測と合わない観測 1 つの前後 1 秒（RefineInput.meetLost）。高い fps では前後 0.3 秒: 見失いは一瞬で、
// 1 秒の中の手は正解と比べて全部合っていた（docs/history.md の「推定の印を狭くする」）
export const MEET_LOST: { ms: number; run: number; gap?: number; highFpsMs?: number } = { ms: 1000, run: 1, highFpsMs: 300 };
// 読みの多い観測（ID 8 枚以上）の後ろ向きは候補 32・深く探す仮説 4（既定 128・16）。実物 10 本で答えは同じ、後ろ向きは約半分
export const RICH: RichOptions = { minIds: 8, beamWidth: 32, deepHyps: 4 };
export const DEEP_DECODER = { beamWidth: 256, maxMovesPerStep: 4, deepHyps: Infinity, deepAlways: DEFAULT_DECODER.deepAlways };
// 1 回目で、2 手までで説明できても 3〜4 手まで探す仮説の数（RefineInput.firstDeepAlways。docs/history.md の「正しい道が切られるわけ」）。
// 既定は 0（前の通り）: 16 で 1×1 の 24 本は 2 回目 6 → 1 本・止めた後の最大 75 → 40 秒だが、中央 2.1 → 5.4 秒・ソルブ中の前向きが 3 割重い
export const FIRST_DEEP_ALWAYS = 0;
const DEEP_BACKWARD_MS = 60000;
// 2 回目の後ろ向きは、評価した候補がこれだけになっても前後がつながらなければやめて橋渡しへ（時間の DEEP_BACKWARD_MS と先に来た方）。
// つながる本は 2 回目の後ろ向きが 0.3〜1.3M でつないでいた（実機 001936 が 1.34M でいちばん多い。1.0M ではつながらず推定 6 手の橋渡しになる）。
// つながらない本は 60 秒（2.3〜3.0M）探していた。bench-2 の 1.5Mbps と実機で 2 回目に入る 14 本は答えが同じで、Node の止めた後の最大 122 → 98 秒
// （docs/history.md の「止めた後の待ちを短くする」）。iPhone は Node の 2〜3 倍遅いので、そこでは時間の上限が先に来る（今より長くはならない）
const DEEP_BACK_EVALS = 1_500_000;
// 後ろ向きだけの答え（始まりの状態が違う）を認めなかった後の 2 回目の時間の上限（Node。iPhone では 2〜3 倍）。届かなければ 1 回目の結果
// （終わりに届かない: タイムの終わりは後ろ向きに追えた手から）で終える。1.5Mbps の IMG_5048 で、2 回目が後ろ向き 60 秒・橋渡し・前向きを補うまで
// 探して 1 本 133 秒かかり、それでも届かなかった
const DEEP_AFTER_REJECT_MS = 30000;
// 2 回目の探す所（前向き・後ろ向き）の時間の上限（Node の ms。iPhone では 2〜3 倍）。過ぎたら、そこまでの後ろ向きでつなぐ・橋渡し・
// 見えなかった手を足して完成させる（足した手は inferred）。既定は上限なし: 10・15・20・30 秒のどれでも実機 001936（4 個）の完成を失った
// （2 回目の前向きだけで Node 50〜57 秒）。30 秒なら失うのはその 1 本で、2 回目に入る 17 本の止めた後の最大 113 → 58 秒（docs/history.md の
// 「2 回目に時間の上限」）。比べるときは URL の ?deepms=30（controller.ts）
const DEEP_MS = Number.POSITIVE_INFINITY;
// RefineInput.bridgeEnough の既定（1 回目の橋渡しで足した手の数の上限）
export const BRIDGE_ENOUGH = 8;
// 1 回目の後ろ向きを、前向きが見失い始めた所のこれだけ前まで進めてもつながらなければ、一度橋渡しを試す（OfflineOptions.earlyBridge）
const EARLY_BRIDGE_MS = 3000;
// 1 回目がつながらなかったときのやり直しの候補の数（1 回目は 128。初めから 256 だと、ソルブ中に進める前向きが 1.7 倍重い）
const WIDE_BEAM = 256;

// 精密解析の読みに、同じ時刻のライブの読みで足りないマスを足す（RefineInput.liveFeed の lagMs）。同じスロットの面は ID が食い違わなければ
// 空いたマスを、精密解析にないスロットの面は ID がほかの面と重ならなければ面ごと。どちらにもない ID だけ足す。
// 実機の書き出し 8 本で、止まっている所の同じフレームの読みは精密解析だけ 10626・ライブだけ 6961・両方 27254（片方だけの読みもどちらも答えと 95% 合う）
export function mergeLiveFaces(r: FrameResult, live: DetectedFace[]): FrameResult {
  const have = new Set(r.faces.flatMap((x) => (x.ids ?? []).filter((id, k) => id >= 0 && x.valid[k])));
  const faces: DetectedFace[] = r.faces.map((x) => ({ ...x, ids: x.ids ? [...x.ids] : new Array<number>(9).fill(-1), valid: [...x.valid], labs: [...x.labs], weight: [...x.weight] }));
  let added = 0;
  for (const lf of live) {
    const lids = (lf.ids ?? []).map((id, k) => (id >= 0 && lf.valid[k] ? id : -1));
    const rf = faces.find((x) => x.slot === lf.slot);
    if (rf) {
      const ids = rf.ids as number[];
      if (lids.some((id, k) => id >= 0 && ids[k] >= 0 && ids[k] !== id)) continue;
      lids.forEach((id, k) => {
        if (id < 0 || ids[k] >= 0 || have.has(id)) return;
        ids[k] = id;
        rf.valid[k] = true;
        rf.labs[k] = lf.labs[k];
        rf.weight[k] = lf.weight[k];
        have.add(id);
        added++;
      });
    } else if (lids.some((id) => id >= 0) && !lids.some((id) => id >= 0 && have.has(id))) {
      faces.push(lf);
      for (const id of lids) if (id >= 0) have.add(id);
      added++;
    }
  }
  return added ? { ...r, faces } : r;
}

export class Refiner {
  readonly engine: TrackerEngine;
  private memory = {}; // フレームの間で引き継ぐもの（processFrame）
  latticeReader: LatticeReader | null = null; // RefineInput.lattice
  private config: PipelineConfig;
  // 軽い検査
  private ref: CellSignature | null = null; // 最後に精密に処理したフレームのマスの色
  private lastGateT = -Infinity; // 最後に精密に処理すると決めたフレーム
  private held: { img: PixelSource; t: number } | null = null; // 飛ばした直前のフレーム
  private tail = 0;
  private picked: { img: PixelSource; t: number } | null = null; // 最後に精密な処理に回したフレーム
  gated = 0; // 軽い検査で飛ばしたフレームの数
  readonly patches: PatchFrame[] = [];
  readonly looks: { t: number; solved: boolean }[] = []; // フレームごとの「完成して見えるか」
  frames = 0;
  lastT = 0;
  // 通したフレームの間隔の数（RefineInput.sameApart の既定: 高い fps で撮ったか）
  private gapN = 0;
  private fastGapN = 0;
  // 高い fps（通したフレームの半分より多くが前のフレームから FAST_GAP_MS 未満）で撮ったか
  get highFps(): boolean {
    return this.fastGapN * 2 > this.gapN;
  }
  method = "";
  // 前向きの再構成を観測が出るたびに進めておく（result で後ろ向きとつなぐだけにする）
  private forward: OfflineForward | null;
  private fedObs = 0;
  // ステッカーの動きの方程式の材料（フレームごとの読み: 面・ID・マーカーの向き・外枠。1 フレーム数百バイト）。pieces のときだけ
  private sights: SightFrame[] = [];
  piecesMs = 0; // 調査用: ステッカーの動きの方程式の解き直しにかかった時間（使わなければ 0）
  // 調査用: タイムの端を、inferred の端の手の層の動きで確かにした（startByLayer・endByLayer）。endByLooks: 完成して見え始めたフレームでも
  // 終わりを決められた（前の決まり「端の手が inferred なら時刻も不確か」で何本が「一部推定」だったかを数えるため）
  edgeInfo = { startByLayer: false, endByLayer: false, endByLooks: false };
  // 回し始める前に確かに読めたステッカー（後ろ向きだけでたどり着いた始まりの状態を照らす: src/track/startCheck.ts）
  private sure = new SureLog();
  startVerdict: StartVerdict | null = null; // 調査用: 最後に照らした結果

  constructor(
    private cv: CV,
    private input: RefineInput,
  ) {
    const opts = input.engine ?? {};
    this.engine = new TrackerEngine(Uint8Array.from(input.state), input.refs, {
      ...opts,
      decoder: { ...opts.decoder, ...REFINE_ENGINE.decoder },
      logMs: Infinity,
      keepObservations: true,
      // 前向きは OfflineForward が解くので、同じ観測をデコーダにも通すのは要るときだけ（backupDecoder）。当てはめだけで読むときに限る:
      // ほかの読みはデコーダが確信した観測で代表色を寄せていて、色の読みが変わる
      deferDecoder: input.lattice === "only" && input.keepPatchesMs === undefined,
      repeatMs: 0,
    }, input.orients);
    this.forward = input.keepPatchesMs === undefined ? new OfflineForward(Uint8Array.from(input.state), this.offlineOptions()) : null;
    // ソルブ後の解析は時間をかけてよいので、二値化の窓を細かく試し、読めなかったマスは全部読み直す。
    // 直前のフレームのマーカーの周りだけで検出する（縁の近くに見つかったら全体でやり直す）
    this.config = { ...DEFAULT_PIPELINE, ...REFINE_PIPELINE, ...input.pipeline, arucoThorough: true, arucoRegion: true, ...(input.lattice === "only" ? { arucoDetectOnly: true } : {}) };
    if (input.latticeQuads) this.config = { ...this.config, arucoQuad: { ...(typeof this.config.arucoQuad === "object" ? this.config.arucoQuad : {}), unread: true } };
  }

  // インスペクションの終わり（リアルタイムが回し始めたと判定した少し前）。それより前のフレームは間引いて渡されている
  // （vision.worker.ts の INSPECT_*）ので、その間に読めた「打ち消し合って消えた手」（持ち替えの読み違い）はタイムの端に使わない。
  // 打ち消されずに残った最初の手がその間にあれば、リアルタイムが回し始めを遅く判定しただけなので、その手の回し始めをそのまま使う
  // （実物のソルブで、最初の F は本当にリアルタイムの開始の 0.7 秒前に回していた。以前はその後の手の回し始めに直して不確かにしていた）
  private inspectUntil = -Infinity;
  setInspectUntil(t: number): void {
    this.inspectUntil = t;
  }

  // 解析する範囲の終わりを決める（ソルブ中から解析していて、止めた時刻が分かったとき）
  setEnd(to: number): void {
    this.input.to = to;
  }

  // ライブが揃ったと判断して止めた時刻（RefineInput.stop）
  setStop(stop: LiveStop | undefined): void {
    this.input.stop = stop;
  }

  private forwardCosts: ForwardShow["costs"] = [];
  /** 前向きの途中（RefineInput.forwardShow のときだけ） */
  takeForward(): ForwardShow | null {
    if (!this.forward || !this.input.forwardShow) return null;
    const costs = this.forwardCosts;
    this.forwardCosts = [];
    return { t: this.lastT, moves: this.forward.fwd.bestMoves().map((m) => ({ move: m.move, t: m.t })), costs };
  }

  private offlineOptions(): OfflineOptions {
    const th = this.input.thin;
    return {
      decoder: { ...this.input.engine?.decoder, ...DEFAULT_OFFLINE.decoder, deepAlways: this.input.firstDeepAlways ?? FIRST_DEEP_ALWAYS },
      ...(this.input.firstDeepAlwaysBack !== undefined ? { backDeepAlways: this.input.firstDeepAlwaysBack } : {}),
      backwardMs: BACKWARD_MS,
      startCheck: (s, until) => this.checkBackwardStart(s, until),
      ...(th === false ? {} : { thin: th === undefined || th === "light" ? THIN_LIGHT : { ...THIN_OFFLINE, ...(typeof th === "object" ? th : {}) } }),
      ...(this.input.rich === false ? {} : { rich: typeof this.input.rich === "object" ? this.input.rich : RICH }),
      ...this.input.cap,
    };
  }

  // 後ろ向きだけでたどり着いた始まりの状態を、回し始める前（その答えの最初の手の START_GUARD_MS 前まで。インスペクションの終わりが
  // 分かっていればそこまで）の確かな読みと照らす。食い違う・確かな読みが足りなければ認めない（完成にしない）
  private checkBackwardStart(state: CubeState, until: number): boolean {
    const end = Math.min(until, this.inspectUntil > Number.NEGATIVE_INFINITY ? this.inspectUntil : Number.POSITIVE_INFINITY) - START_GUARD_MS;
    const v = judgeBackwardStart(state, Uint8Array.from(this.input.state), this.sure.stable(this.input.from, end));
    this.startVerdict = v;
    return v.ok;
  }

  // 終わりに届かなかったときの控えの前向き（TrackerEngine のデコーダ）。ためてある観測を通してから返す
  private backupDecoder() {
    this.engine.catchUp();
    return this.engine.decoder;
  }

  push(img: PixelSource, t: number): void {
    for (const f of this.gate(img, t)) this.full(f.img, f.t);
  }

  // 軽い検査: このフレームで精密に処理するもの（0〜2 枚。時刻順）。飛ばすフレームは取っておく（変わったときに直前の 1 枚として処理する）。
  // 検出を別の Worker で並列にするときは、返ったフレームを検出してから順に full に渡す（基準は最後に処理し終えたフレーム）
  gate(img: PixelSource, t: number): { img: PixelSource; t: number }[] {
    if (t < this.input.from || t > this.input.to) return [];
    if (this.input.gate === false) return [{ img, t }];
    const forced = !this.ref || this.tail > 0 || t - this.lastGateT >= GATE_KEEP_MS;
    const changed = !this.ref || !sameCells(img, this.ref);
    if (!forced && !changed) {
      this.held = { img: copyImage(img, this.held?.img), t };
      this.gated++;
      return [];
    }
    // 変わった: 変わる前の最後の 1 枚から精密に処理する
    const out = changed && this.held ? [this.held] : [];
    this.held = null;
    out.push({ img, t });
    this.tail = changed ? GATE_TAIL : Math.max(0, this.tail - 1);
    this.lastGateT = t;
    // 検出を並列にすると、処理し終える前に次のフレームが来る。基準の色を、処理に回したこのフレームのものにしておく
    // （古いフレームの色と比べると、変わった後の数枚が「変わった」と出続けて、止まっていても飛ばせなかった）
    this.picked = { img, t };
    if (this.ref) this.ref = resample(img, this.ref);
    return out;
  }

  // シールの大きさ（Swift の読み（fromNative）は、大きさも貼った位置も Swift が直して送る）
  private get design(): StickerDesign {
    return designOf(this.config.arucoDesign ?? STANDARD_DESIGN.key);
  }
  // 当てはめに渡すマーカー: 今のシールの大きさ・マスの真ん中にまっすぐ貼ってあったときの四隅に
  private fitted<T extends { id: number; corners: number[]; side: number }>(ms: T[]): T[] {
    return straightenAll(standardSize(ms, this.design), this.config.placement);
  }
  get pipelineConfig(): PipelineConfig {
    return this.config;
  }

  // ソルブ中はライブの読みを使う（RefineInput.liveFeed。vision.worker.ts の stream-live）
  get liveFeed(): RefineInput["liveFeed"] {
    return this.input.liveFeed;
  }
  // 精密に処理するフレームと同じ時刻のライブの読み（RefineInput.liveFeed の lagMs。vision.worker.ts が渡す）
  liveAt?: (t: number) => DetectedFace[] | undefined;
  liveMerged = 0; // ライブの読みを足したフレームの数（調査用）
  liveMatched = 0; // 同じ時刻のライブの読みがあったフレームの数（調査用）

  // 精密に処理したフレームの結果（調査用: tests/debug/realVideo.debug.test.ts。止めた後の画面の知らせ: src/vision/showFeed.ts・録画に重ねる線: fitFeed.ts）
  onFrame?: (t: number, r: FrameResult) => void;
  frameSize: [number, number] = [0, 0]; // onFrame のフレームの大きさ（画素）
  // いま通したフレームに当てはめたキューブ（録画に重ねる線。onFrame の中で 1 回だけ読む）。2 つ目の当てはめ（四角あり）があればそちら
  private readonly fitShow = new FitShow();
  fitNow(t: number): LiveFit | null {
    const l = this.latticeReader;
    const out = l?.lastMotion ?? l?.last;
    return l && out ? this.fitShow.step(t, l.cam, out, l.lastMarkers) : null;
  }
  // 解き直しの観測ごとの 1 歩（止めた後の画面の知らせ: src/vision/showFeed.ts）。read = 録画を読みながら進めた前向き
  onSearch?: (stage: SearchStage | "read", e: SearchStep) => void;
  private searchHook(stage: SearchStage): Pick<OfflineOptions, "onSearch"> {
    const f = this.onSearch;
    return f ? { onSearch: (e) => f(stage, e) } : {};
  }

  // 次に検出するフレームの切り出し（別の Worker で検出するとき。最後に処理し終えたフレームのマーカーの範囲から）
  detectHint(img: PixelSource, t: number): DetectHint | null {
    return this.config.arucoRegion ? detectHint(this.memory, img, t) : null;
  }

  // 精密に処理する。detected: 別の Worker で検出しておいたマーカー
  full(img: PixelSource, t: number, detected?: Marker[]): void {
    if (this.config.bare) return this.fullBare(img, t);
    this.frameSize = [img.width, img.height];
    const t0 = performance.now();
    let r = processFrame(this.cv, img, t, this.config, this.memory, detected);
    const t1 = performance.now();
    if (this.input.lattice) {
      this.latticeReader ??= new LatticeReader(img.width, img.height);
      const given = this.input.lattice === "one" || this.input.lattice === "only" ? (markersOf(this.memory) ?? []) : undefined;
      // 当てはめだけは面を組まないので、焦点距離を決める面（30 フレームに 1 回）だけここで組む（組まないと 0.85 × 長辺のまま。実機の書き出しは約 0.76）
      const focalFaces =
        this.input.lattice === "only" && given?.length
          ? () => reconstructFaces(given, img, null, stickerScheme(this.config.stickers), undefined, true, this.design).faces.map((f) => ({ ...f, rot: 0 }))
          : undefined;
      const sized = given && this.fitted(given);
      let m = this.latticeReader.read(img, t, r, sized, focalFaces);
      // 案2: 当てはめた格子の、読めなかったマスを画素で読む（RefineInput.latticeGrid）
      const extra = this.input.latticeGrid && this.input.lattice === "only" && given ? this.gridLattice(img, m, given) : null;
      if (extra) m = extra.r;
      if (this.input.latticeQuads && this.input.lattice === "only") this.latticeReader.stepMotion(t, [...(sized ?? []), ...this.fitted(extra?.markers ?? [])], standardSize(unreadOf(this.memory), this.design).map((u) => ({ side: u.side, corners: u.corners })));
      // 当てはめだけ: 当てはめが作った面は引き継ぎではなく直接の読み。手の時刻のためにマスごとのマーカーのずれを付ける
      if (this.input.lattice === "only") m = { ...m, faces: m.faces.map((f) => ({ ...f, held: false, shift: shiftsOf(f.H, f.ids ?? [], given ?? []) })) };
      // share（ライブの読みを使う）で、ライブの読みを使い始めた後は、録画を読んだフレームでも当てはめを読みに足さない（fromLive と同じ。
      // 当てはめがライブのマーカーと録画のマーカーを交互に受けるので、足すと実機の書き出し 201457 で前後がつながらなかった）
      const lf = this.input.liveFeed;
      const from = this.input.inspectUntil ?? (this.inspectUntil === -Infinity ? Infinity : this.inspectUntil);
      if (this.input.lattice === "only" || !(lf?.share && t >= from + lf.headMs)) r = m;
    }
    const t2 = performance.now();
    const lf = this.liveAt?.(t);
    if (lf) {
      this.liveMatched++;
      const m = mergeLiveFaces(r, lf);
      if (m !== r) this.liveMerged++;
      r = m;
    }
    this.take(t, r, img);
    const st = this.stageMs;
    st.frames++;
    st.recognize += t1 - t0;
    st.lattice += t2 - t1;
    st.track += performance.now() - t2;
  }
  // 案2（ID なしの追従）: キューブ当てはめが作った面の格子（読めたマーカーから決めた姿勢で写したもの）の、ID の読めなかったマスを
  // 画素で直接読む（格子で読む gridReadFaces と同じ読み方）。読めたマスを面の読みに足し、読めたマーカーを返す
  readonly gridStats = { frames: 0, cells: 0, ms: 0 };
  private gridLattice(img: PixelSource, m: FrameResult, given: Marker[]): { r: FrameResult; markers: Marker[] } {
    const t0 = performance.now();
    const vf = m.faces.map((f) => {
      const ids = f.ids ? [...f.ids] : new Array(9).fill(-1);
      return { slot: f.slot, colors: ids.map((id) => (id >= 0 ? Math.floor(id / 9) : -1)), ids, conf: new Array(9).fill(1), outline: [], H: f.H };
    });
    const markers = gridReadFaces(img as never, vf, given, stickerScheme(this.config.stickers), this.design);
    let n = 0;
    const faces = m.faces.map((f, k) => {
      const ids = vf[k].ids;
      if (!ids.some((id, c) => id >= 0 && (f.ids?.[c] ?? -1) < 0)) return f;
      const g = { ...f, ids: [...ids], labs: [...f.labs], valid: [...f.valid], weight: [...f.weight] };
      ids.forEach((id, c) => {
        if (id < 0 || (f.ids?.[c] ?? -1) >= 0) return;
        g.labs[c] = [...GRID_REFS[Math.floor(id / 9)]] as typeof g.labs[number];
        g.valid[c] = true;
        g.weight[c] = 1;
        g.found++;
        n++;
      });
      return g;
    });
    this.gridStats.frames++;
    this.gridStats.cells += n;
    this.gridStats.ms += performance.now() - t0;
    return { r: { ...m, faces }, markers };
  }
  // ライブの Worker が読んだフレームを、録画を読まずにそのまま通す（RefineInput.liveFeed の share）。キューブ当てはめ（RefineInput.lattice）は
  // ライブが検出したマーカーで続けるが、見えた通りの 3D の材料にだけ使い、読みには足さない（足すと実機の書き出し 201457 で前後が
  // つながらず 60 秒の橋渡しになった。ライブのマーカーは縮めて検出した粗い角）
  // img: 録画のこのフレームの画素（あれば、タイムの端を画素で詰めるパッチ・軽い検査の基準を作る。認識はしない）
  fromLive(t: number, r: FrameResult, markers: MarkerObs[], width: number, height: number, img: PixelSource | null = null): void {
    this.frameSize = [width, height];
    const t1 = performance.now();
    markers = this.fitted(markers);
    if (this.input.lattice) {
      this.latticeReader ??= new LatticeReader(width, height);
      const m = this.latticeReader.read({ data: NO_PIXELS, width, height }, t, this.input.lattice === "only" ? EMPTY_FRAME : r, markers);
      // 当てはめだけで読む（lattice "only"）なら、ライブの面は使わず、ライブのマーカーで当てはめた面を読みにする（録画を読むフレームと同じ形）
      if (this.input.lattice === "only") r = { ...m, faces: m.faces.map((f) => ({ ...f, held: false, shift: shiftsOf(f.H, f.ids ?? [], markers) })) };
    }
    const t2 = performance.now();
    this.take(t, r, img);
    const st = this.liveStageMs;
    st.frames++;
    st.lattice += t2 - t1;
    st.track += performance.now() - t2;
  }
  // 枠なしのシールの録画（Web 版。src/aruco/bareRead.ts）: Swift の読みを WebAssembly で動かし、答えは下の fromNative に通す
  private bareReader: BareReader | null = null;
  private fullBare(img: PixelSource, t: number): void {
    const t0 = performance.now();
    this.bareReader ??= new BareReader(img.width, img.height, { design: this.design.key, placement: this.config.placement, lens: this.config.lensFocal });
    const f = this.bareReader.step(img, t);
    this.stageMs.recognize += performance.now() - t0;
    if (!f) return;
    if (f.pair) this.addPair(f.pair);
    this.fromNative(t, f.markers, f.out, img.width, img.height, f.cam.f, undefined, img);
  }
  // Swift が読んだフレーム（全部 Swift の 240fps で読む: native/detect の検出とキューブ当てはめ）を通す。録画の画素は使わない（認識もしない）。
  // markers: Swift が検出したマーカー・out: Swift のキューブ当てはめの結果（JS の LatticeTracker と 1 ビットまで同じ）。focal: 当てはめに使った焦点距離
  // 当てはめだけで読む（lattice "only"）と同じく、当てはめた面だけを読みにする
  // motion: 2 つ目の当てはめ（ID の読めない四角も渡したもの。Swift の readStart の quads。Swift の読みでは既定で送る）の答え。見えた通りの 3D だけに
  // 使う（latticeQuads が false のときは使わない）
  // img: 録画のこのフレームの画素（Web 版の枠なしのシールだけ。タイムの端を画素で詰めるパッチ・軽い検査の基準を作る）
  fromNative(t: number, markers: MarkerObs[], out: LatticeOut, width: number, height: number, focal: number, motion?: LatticeOut, img: PixelSource | null = null): void {
    if (t < this.input.from || t > this.input.to) return;
    this.frameSize = [width, height];
    const t1 = performance.now();
    this.latticeReader ??= new LatticeReader(width, height);
    this.latticeReader.cam.f = focal;
    const m = this.latticeReader.use(t, EMPTY_FRAME, markers, out);
    if (motion && this.input.latticeQuads !== false) this.latticeReader.useMotion(t, markers, motion);
    const r = { ...m, faces: m.faces.map((f) => ({ ...f, held: false, shift: shiftsOf(f.H, f.ids ?? [], markers) })) };
    const t2 = performance.now();
    this.take(t, r, img);
    const st = this.liveStageMs;
    st.frames++;
    st.lattice += t2 - t1;
    st.track += performance.now() - t2;
  }
  // 層の回しの読み（Swift の LayerPair）の決まった答えを古い順に。間引くフレームに付いたものも全部渡す
  addPair(p: PairStep): void {
    this.pairSteps.push(p);
  }
  private readonly pairSteps: PairStep[] = [];
  // 調査用（realVideo の REAL_NATIVE_SIM）: Swift の読みの代わりを JS で作って fromNative に通す（検出は精密解析と同じ・当てはめは焦点距離を
  // 決めたまま全フレーム。画素は渡さない）。lattice "only" のときだけ（検出だけの設定）
  private simTracker: LatticeTracker | null = null;
  private simMotion: LatticeTracker | null = null;
  readonly simTimes: [number, number, number, number][] = []; // 時刻・検出 ms・当てはめ ms・マーカーの数
  simNative(img: PixelSource, t: number, focal: number): void {
    if (t < this.input.from || t > this.input.to) return;
    const t0 = performance.now();
    processFrame(this.cv, img, t, this.config, this.memory);
    const markers = this.fitted(markersOf(this.memory) ?? []);
    // ID の読めない四角（RefineInput.latticeQuads のときだけ。検出の設定に unread を足している）
    const quads = standardSize(unreadOf(this.memory), this.design).map((u) => ({ side: u.side, corners: u.corners }));
    const t1 = performance.now();
    this.simTracker ??= new LatticeTracker({ f: focal, cx: img.width / 2, cy: img.height / 2 }, SWIFT_LATTICE);
    const out = this.simTracker.step(t, markers, []);
    // 2 つ目の当てはめ（四角あり）: Swift の NativeReader と同じく、四角なしの当てはめと同じ焦点距離で
    if (this.input.latticeQuads) this.simMotion ??= new LatticeTracker(this.simTracker.cam);
    const motion = this.simMotion?.step(t, markers, quads) ?? null;
    this.stageMs.recognize += performance.now() - t0;
    this.simTimes.push([t, t1 - t0, performance.now() - t1, markers.length]);
    // Swift から届くのと同じ書き方を通す（latticeWire）
    const [f] = decodeLat(encodeLat([{ t, cam: this.simTracker.cam, markers, quads: [] }], [out], [motion]));
    this.fromNative(f.t, f.markers, f.out, img.width, img.height, f.cam.f, f.motion);
  }
  // fromLive・fromNative で通したフレームの数と時間の内訳（ms の合計。調査用）
  readonly liveStageMs = { frames: 0, lattice: 0, track: 0 };

  // 精密に処理したフレームの時間の内訳（ms の合計。調査用: realVideo）: 認識（検出〜面〜格子で読む〜色〜回転途中の形）・キューブ当てはめ・
  // 追跡（観測器・前向きのビームサーチを含む）
  readonly stageMs = { frames: 0, recognize: 0, lattice: 0, track: 0 };

  // 認識の済んだフレームを通す（調査用: 書き出した認識の結果で解き直しだけ回す。画素のパッチ・軽い検査の基準は作らない）
  replay(t: number, r: FrameResult): void {
    this.take(t, r, null);
  }

  // スロットがありえないとして捨てたフレームの数（調査用）
  slotDropped = 0;
  private take(t: number, r: FrameResult, img: PixelSource | null): void {
    // ライブの読みと録画の読みを混ぜるとき（RefineInput.liveFeed）、取っておいたフレームが後から来ても時刻を戻さない
    if (this.input.liveFeed && this.frames > 0 && t <= this.lastT) return;
    this.onFrame?.(t, r);
    // 確かめるのは、反対の面（右と左・上と下）が同時に見えたことになるフレームだけ（ライブの slotsPlausible のうち、四隅の向きを使わない所。
    // センターと面の接し方まで見ると、崩す所で観測が途切れて後ろ向きが見失った: 5669）。引き継いだ面だけのフレームは確かめない（同じ理由）
    if (this.input.slotCheck !== false && r.faces.length > 1 && r.faces.some((f) => !f.held) && !slotsPlausible(sightFrame(t, { faces: r.faces, quads: [] }))) {
      // 引き継いだ面（held: 前のフレームの格子の位置で読んだ 1〜2 枚）が食い違いのもとなら、それだけ外す
      const fresh = { ...r, faces: r.faces.filter((f) => !f.held) };
      const ok = fresh.faces.length > 0 && fresh.faces.length < r.faces.length && slotsPlausible(sightFrame(t, { faces: fresh.faces, quads: [] }));
      if (!ok) this.slotDropped++;
      r = ok ? fresh : { ...r, faces: [] };
    }
    if (this.input.pieces && r.faces.length) this.sights.push(sightFrame(t, r));
    this.sure.push(t, r.faces.map((f) => ({ slot: f.slot, ids: f.ids, w: f.weight })));
    // 基準: この格子で、処理に回したいちばん新しいフレームの色（1 か所で処理するときは、このフレーム）
    if (img) {
      const latest = this.picked && this.picked.t > t ? this.picked.img : img;
      // 見えている面が減ったフレーム（回している途中・指）の後は、続けて精密に処理する: 残った面だけを基準にすると、回している面
      // そのもの（揃った面は回しても真ん中あたりの色が変わらない）だけが残ったとき、回している間のフレームを「同じ」とみて飛ばす
      const before = this.ref?.faces.length ?? 0;
      this.ref = signatureOf(latest, r.faces);
      if ((this.ref?.faces.length ?? 0) < before) this.tail = Math.max(this.tail, GATE_TAIL);
    }
    const reading = frameReading(t, r);
    this.engine.push(reading);
    if (this.forward) {
      const log = this.engine.observationLog;
      for (; this.fedObs < log.length; this.fedObs++) {
        const n = this.forward.F.length;
        this.forward.feed(log[this.fedObs]);
        if (this.input.forwardShow && this.forward.F.length > n) this.forwardCosts.push({ t: log[this.fedObs].t, cost: this.forward.F[n].hyps[0]?.obsCost ?? 0 });
        // 止めた後の画面: 録画を読みながら進めた前向きの様子（送らずに数えるだけ）
        if (this.onSearch && this.forward.F.length > n) this.onSearch("read", { dir: "f", t: log[this.fedObs].t, hyps: this.forward.F[n].hyps });
      }
    }
    this.looks.push({ t, solved: reading.faces.length > 0 && this.engine.looksSolved(reading) });
    if (img) this.patches.push({ t, faces: r.faces.map((f) => facePatch(img, { ...f, labs: f.labs })) });
    this.prunePatches(t);
    if (this.frames > 0) {
      this.gapN++;
      if (t - this.lastT < FAST_GAP_MS) this.fastGapN++;
    }
    this.frames++;
    this.lastT = t;
  }

  // 画素のパッチ（1フレーム 10KB 程度）は、最初の手の前後と、直近の数秒（最後の手の前後）だけ残す
  private prunePatches(t: number): void {
    const hint = this.input.startHint;
    const P = this.patches;
    if (hint === undefined) {
      const keep = this.input.keepPatchesMs;
      if (keep !== undefined) {
        let k = 0;
        while (k < P.length && P[k].t < t - keep) k++;
        if (k > 30) P.splice(0, k);
      }
      return;
    }
    let i = 0;
    while (i < P.length && P[i].t <= hint + 1500) i++;
    let j = i;
    while (j < P.length && P[j].t < t - 3000) j++;
    if (j - i > 30) P.splice(i, j - i);
  }

  // m と同じ時刻・姿勢で、同じ軸の反対の面を回す手（その層の動きを調べるため）
  private opposite(m: { move: number; t0?: number; t: number; orient: number }) {
    return { move: OPPOSITE[moveFace(m.move)] * 3, t0: m.t0, t: m.t, orient: m.orient };
  }

  // ステッカーの動きの方程式（src/track/pieces）で解き直す。完成までつながらなければ null。tick: 進み具合の知らせ（STALL_MS の見張り）
  private decodeByPieces(target: CubeState, tick?: () => void): OfflineResult | null {
    const began = performance.now();
    const table = buildTable(this.sights, this.input.piecesOptions?.table);
    const o = this.input.piecesOptions;
    const start = Uint8Array.from(this.input.state);
    const r = this.input.pieces === "v1" ? decodePieces(table, start, target, { ...o?.decode, tick }) : solvePieces(table, start, target, { ...withoutStep(o?.decode), ...o?.solve, tick });
    this.piecesMs = performance.now() - began;
    if (!r.reachedEnd) return null;
    const frames = table.frames;
    // 回し始めの手がかり（t0）: 見え方の境目は粗いので、回す層のピースが回す前の位置に最後に見えたフレームまで詰める
    // （手の時刻の判定 timing.ts は t0 から遡って動き出しを探す。早すぎると見つけられず、タイムの端が不確かになる）
    let pos = piecesOf(Uint8Array.from(this.input.state));
    let prevT = -Infinity;
    const t0s = r.moves.map((m) => {
      const bit = 1 << m.move;
      let t0 = m.t0;
      for (let g = frames.length - 1; g >= 0; g--) {
        const fr = frames[g];
        if (fr.t >= m.t) continue;
        if (fr.t <= Math.max(m.t0, prevT)) break;
        let seen = false;
        for (const gr of fr.groups) {
          if (gr.mode !== 0) continue;
          for (let i = 0; i < gr.n && !seen; i++) {
            const k = gr.P[i];
            if (k < 20 && TOUCH[pos[k]] & bit && gr.A[i] === pos[k]) seen = true;
          }
        }
        if (seen) {
          t0 = fr.t;
          break;
        }
      }
      const P = PERM[m.move];
      pos = Uint8Array.from(pos, (x) => P[x]);
      prevT = t0;
      return t0;
    });
    // 手のときの姿勢（認識のスロットと合うもの。手の時刻の判定がスロットで層を見る）: その手の後、いちばん近いフレーム
    let orient = this.backupDecoder().best().orient;
    for (const fr of frames)
      if (fr.orient >= 0) {
        orient = fr.orient;
        break;
      }
    let f = 0;
    const moves: DecodedMove[] = r.moves.map((m, i) => {
      while (f < frames.length && frames[f].t < m.t) f++;
      for (let k = f; k < frames.length && frames[k].t - m.t <= 500; k++)
        if (frames[k].orient >= 0) {
          orient = frames[k].orient;
          break;
        }
      return { move: m.move, t0: t0s[i], t: m.t, orient, ...(m.inferred ? { inferred: true } : {}) };
    });
    return { moves, method: "meet", meetAt: -1, cost: r.cost, reachedEnd: true };
  }

  // target: 最後の状態が分かっていれば（タイマーなら完成）、それにたどり着く仮説を選ぶ
  // onPhase: 段階を知らせる（解き直しの後に "timing"。落ちたときにどこで落ちたかを残すため: src/app/crashGuard.ts）。解き直しの間も
  // "decode" をときどき（呼ぶ側で間引く）: 本体は知らせが届かないと止まったとみなしてやり直す（controller.endAnalysis の STALL_MS）
  deepUsed = false; // 調査用: 2 回目の深い解き直しの結果を使った
  stopTried = ""; // 調査用: 止めた時刻での打ち切りを試した結果（"" = 試さない・prefix・decode・decode-rejected: 理由）
  deepTimedOut = false; // 調査用: 2 回目が時間の上限で打ち切られた
  // 調査用: 1 回目・2 回目の解き直しの結果の形と、つないだ観測の時刻（meet: つないだ観測・bridge: 隠れた区間の始まり）
  passes: { first: string; firstJoinT: number | null; wide?: boolean; deep?: string; deepJoinT?: number | null } = { first: "", firstJoinT: null };
  // 調査用: 1 回目・2 回目の段ごとの時間と仕事の量（評価した候補・橋渡しで調べた観測）
  stats: { first: OfflineStats; deep?: OfflineStats } = { first: { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 } };
  // 調査用: 解き直しが終わりまで届かなかったときの答え（"" = 届いた・forward = リアルタイムと同じ前向き・finishDeep = 見えなかった手を足した）
  fallback: "" | "forward" | "finishDeep" = "";
  // 調査用: confirmCheck で推定にした手の数と、印を付けた端の手のうち edgeTiming で時刻が確かにならないもの（端の確かさは今の流れのまま）
  confirmChecked = 0;
  confirmEdges = { start: false, end: false };

  // 調査用: meetLost で推定にした手の数と、推定にした区間（時刻）
  meetLostChecked = 0;
  meetLostSpans: { from: number; to: number }[] = [];
  // confirmCheck の fine: 1 回目の前向きの最良と答えの状態が違う観測が続く所の、前後の同じ観測の間（開いた区間 [from, to]）。
  // 回している途中の観測は、その手の前と後のどちらの状態でもよい。1 回目の前向きは進めておいたもの（同じ観測なら）か、ここで通し直す
  private unsupportedSpans(start: CubeState, ms: readonly DecodedMove[]): { from: number; to: number }[] {
    const valid = this.engine.observationLog.filter((o) => o.faces.length);
    const s0 = Uint8Array.from(this.input.state);
    let pre = this.forward;
    if (!pre?.covers(valid, s0, this.offlineOptions())) {
      pre = new OfflineForward(s0, this.offlineOptions());
      for (const o of valid) pre.feed(o);
    }
    const S: CubeState[] = [start];
    for (const m of ms) S.push(applyMove(S[S.length - 1], m.move));
    const agree = valid.map((o, k) => {
      const best = pre!.F[k]?.hyps[0];
      if (!best) return false;
      let i0 = 0;
      while (i0 < ms.length && ms[i0].t <= o.t) i0++;
      let i1 = i0;
      while (i1 < ms.length && (ms[i1].t0 ?? ms[i1].t) < o.t) i1++;
      for (let i = i0; i <= i1; i++) if (statesEqual(S[i], best.state)) return true;
      return false;
    });
    const spans: { from: number; to: number }[] = [];
    for (let k = 0; k < valid.length; k++) {
      if (agree[k]) continue;
      let l = k;
      while (l + 1 < valid.length && !agree[l + 1]) l++;
      spans.push({ from: k > 0 ? valid[k - 1].t : Number.NEGATIVE_INFINITY, to: l + 1 < valid.length ? valid[l + 1].t : Number.POSITIVE_INFINITY });
      k = l;
    }
    return spans;
  }
  // onQuick: 1 回目でつながらず 2 回目（深い解き直し）に入るとき、その前に 1 回目の答えから作った結果（quick。手順は前向きの途中まで・
  // タイムの端は前向きの最初の手と後ろ向きに追えた最後の手）を先に渡す。本体はこれでタイムを先に出す（2 回目は数十秒かかることがある）
  result(target: CubeState | null = solvedState(), onPhase?: (phase: "decode" | "timing") => void, onQuick?: (r: RefineResult) => void): RefineResult {
    const tick = onPhase ? () => onPhase("decode") : undefined;
    this.piecesMs = 0;
    this.startVerdict = null;
    this.deepTimedOut = false;
    // 前向き（スクランブル後から）と後ろ向き（完成から）の両方で解き直し、辻褄の合う所でつなぐ
    // ステッカーの動きの方程式（RefineInput.pieces）: 完成までつながらなければ、これまでの解き直しに戻す
    const pieces = target && this.input.pieces ? this.decodeByPieces(target, tick) : null;
    let stage: RefineResult["decodeStage"] = pieces ? "pieces" : "first";
    this.stats = { first: { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 } };
    // 2 回目に入るなら、1 回目の橋渡し・前向きを補う所は 2 回目の後に回す（defer。2 回目が推定なしでつながれば省く）
    const deepOn = !pieces && !!target && this.input.deep !== false;
    const defer = deepOn && this.input.defer !== false;
    // 1 回目の橋渡しで完成までつながり、足した手が少なければ、2 回目に入らない（RefineInput.bridgeEnough）
    const enough = this.input.bridgeEnough === false ? -1 : (this.input.bridgeEnough ?? BRIDGE_ENOUGH);
    const base = this.offlineOptions();
    const first = (o: Partial<OfflineOptions>, pre?: OfflineForward) =>
      decodeOffline(this.engine.observationLog, Uint8Array.from(this.input.state), target, this.lastT, { ...base, tick, stats: this.stats.first, ...this.searchHook("first"), ...(defer ? { defer: true } : {}), ...o }, pre);
    const early = (n: number) => (deepOn && enough >= 0 ? { earlyBridge: { ms: EARLY_BRIDGE_MS, enough: n } } : {});
    let off: OfflineResult = pieces ?? first(early(-1), this.forward ?? undefined);
    const joined = (r: OfflineResult) => r.method === "meet" || r.method === "backward";
    const joinT = (r: OfflineResult) => (r.method === "meet" || r.method === "bridge") && r.meetAt >= 0 ? (this.engine.observationLog.filter((o) => o.faces.length)[r.meetAt]?.t ?? null) : null;
    // つながらなければ、候補を増やして 1 回目をやり直す: 速い所で正しい手順が候補から消えただけのことが多く、橋渡し（手が全部推定になる）より
    // 先に試す。それでも前後とも見失えば、早めにやめて橋渡し（earlyBridge）
    const knownPll = deepOn && this.input.knownPll !== false;
    let wide = false;
    let bridged = false;
    if (!pieces && target && !joined(off)) {
      wide = true;
      off = first({ ...early(enough), knownPll, decoder: { ...base.decoder, beamWidth: WIDE_BEAM } });
      // 後に回した橋渡し（resume）をここで進める
      if (deepOn && (enough >= 0 || off.knownPll) && !joined(off)) {
        if (off.resume) off = off.resume();
        bridged = off.reachedEnd && off.method === "bridge" && (!!off.knownPll || off.moves.filter((m) => m.inferred).length <= enough);
      }
    }
    this.passes = { first: off.resume ? "deferred" : off.method, firstJoinT: joinT(off), ...(wide ? { wide } : {}), ...(bridged ? { deep: "skipped" } : {}) };
    if (deepOn && target && off.method !== "meet" && off.method !== "backward" && !bridged) {
      if (onQuick) onQuick(this.finish(off, stage, null, target, tick, undefined, true));
      const verdict = this.startVerdict as StartVerdict | null; // 1 回目の解き直しの中で書き換わる
      const rejected = verdict !== null && !verdict.ok;
      this.stats.deep = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
      const deepMs = this.input.deepMs ?? DEEP_MS;
      const deep = decodeOffline(this.engine.observationLog, Uint8Array.from(this.input.state), target, this.lastT, { ...base, rich: undefined, decoder: { ...base.decoder, ...DEEP_DECODER }, backwardMs: DEEP_BACKWARD_MS, backwardEvals: this.input.deepBackEvals ?? DEEP_BACK_EVALS, ...(Number.isFinite(deepMs) ? { searchDeadline: performance.now() + deepMs } : {}), ...(this.input.deepSearchEvals !== undefined ? { searchEvals: this.input.deepSearchEvals } : {}), tick, stats: this.stats.deep, ...this.searchHook("deep"), ...(rejected ? { deadline: performance.now() + DEEP_AFTER_REJECT_MS } : {}), ...(this.input.deepEvals !== undefined ? { maxEvals: this.input.deepEvals } : {}) });
      this.deepTimedOut = !!deep.timedOut;
      this.passes.deep = deep.method;
      this.passes.deepJoinT = joinT(deep);
      const guessed = (r: typeof off) => r.moves.filter((m) => m.inferred).length;
      // 量の上限（deepEvals）に届いた 2 回目は使わない
      const cutOff = this.input.deepEvals !== undefined && !!deep.timedOut;
      // 後に回した 1 回目の続き: 2 回目が推定なしでつながった（meet）なら、1 回目がどう終わっても 2 回目を使うので省く
      if (off.resume) {
        if (!cutOff && deep.reachedEnd && deep.method === "meet" && guessed(deep) === 0) this.passes.first = "deferred-skipped";
        else {
          off = off.resume();
          this.passes.first = off.method;
          this.passes.firstJoinT = joinT(off);
        }
      }
      if (!cutOff && deep.reachedEnd && (!off.reachedEnd || guessed(deep) < guessed(off) || (guessed(deep) === guessed(off) && deep.method === "meet"))) off = deep;
      this.deepUsed = off === deep;
      stage = off === deep ? "deep" : "deep-tried";
    }
    return this.finish(off, stage, pieces, target, tick, onPhase);
  }

  // 解き直しの答え（off）から結果を作る（タイムの端・まとめ・止めた時刻での打ち切り）。quick: 2 回目の前に先に出す結果（RefineResult.quick。
  // 完成までつながっていなければ見えなかった手を足さず、後ろ向きに追えた最後の手でタイムの終わりを決める）
  private finish(off: OfflineResult, stage: RefineResult["decodeStage"], pieces: OfflineResult | null, target: CubeState | null, tick: (() => void) | undefined, onPhase: ((phase: "decode" | "timing") => void) | undefined, quick = false): RefineResult {
    // 1 回目の meet 以外の答え（1 回目の bridge・2 回目）の確定の手を確かめる（RefineInput.confirmCheck。省けば all）。印を付けるのは
    // 手順・時刻・まとめ方が決まった後（下）: inferred は「見えなかった手」として端の時刻の決め方・まとめ方にも効くので、前に付けると
    // 時刻と手順が変わる（全部を推定にすると、終わりを「完成が見え始めたフレーム」で決め直して始まりの近くになった）
    this.confirmChecked = 0;
    const mode = this.input.confirmCheck ?? "all";
    const check = mode !== "off" && !pieces && off.reachedEnd && (stage === "deep" || off.method === "bridge") ? mode : undefined;
    let moves = off.moves;
    let solved = target ? off.reachedEnd && isSolved(target) : isSolved(this.backupDecoder().best().state);
    let forced = off.method === "forward-finish" ? off.moves.filter((m) => m.inferred && m.t === this.lastT).length : 0;
    this.fallback = "";
    if (!off.reachedEnd) {
      // 再構成で終わりに届かなければ、リアルタイムと同じ前向きの結果に戻す
      this.fallback = "forward";
      const dec = this.backupDecoder();
      moves = dec.bestMoves();
      solved = isSolved(dec.best().state);
      forced = 0;
      if (target && !quick && !statesEqual(dec.best().state, target)) {
        const fixed = finishDeep(dec, target, this.lastT, tick);
        if (fixed) {
          this.fallback = "finishDeep";
          forced = fixed.filter((m) => m.inferred && m.t === this.lastT).length;
          moves = fixed;
          solved = isSolved(target);
        }
      }
    }
    // ライブが揃ったと判断して止めた時刻より後の手は数えない（WCA と同じ: 止めた時点でタイムが決まる）。完成までつながり、止めた後に
    // 回し終わる手があるときだけ（src/track/stopCut.ts）:
    //   1) 手順の途中で、止めた時点の前後に揃いがあれば、そこで切る
    //   2) なければ、止めると決めたフレームまで（揃って見えていた所まで）の観測だけで、完成を終わりとして解き直す。止めた後の往復
    //      （IMG_5049 の上の層の D'・D）を、前の手とまとめて最後の手として読んでいると、手順の途中に揃いが出てこない。前後がつながり、
    //      推定の手が増えず、最後の手が止めた時点の近くで回し終わるときだけ使う
    //      揃った所をフレームで見ていない打ち切りで、今の答えの終わりは見ているなら使わない（endSeen）
    //   どちらもだめなら今のまま（ライブの誤判定に引きずられない）
    let stopCutInfo: RefineResult["stopCut"];
    this.stopTried = "";
    const stop = this.input.stop;
    if (solved && target && isSolved(target) && stop && moves.length) {
      const timesOf = (ms: DecodedMove[]) => {
        const cache = new Map<number, { start: number; end: number }>();
        return (i: number) => {
          let r = cache.get(i);
          if (!r) {
            const tm = this.engine.timing(ms[i]);
            cache.set(i, (r = { start: tm?.start ?? ms[i].t0 ?? ms[i].t, end: tm?.end ?? ms[i].t }));
          }
          return r;
        };
      };
      const at = timesOf(moves);
      const after = moves.filter((_, i) => at(i).end > stop.at + STOP_AFTER_MS).length;
      if (after > 0) {
        const startState = off.reachedEnd && off.startState ? off.startState : Uint8Array.from(this.input.state);
        const cut = stopCut(startState, moves, stop.at, at);
        if (cut) {
          stopCutInfo = { how: "prefix", dropped: moves.length - cut.keep };
          this.stopTried = "prefix";
          moves = moves.slice(0, cut.keep);
          forced = moves.filter((m) => m.inferred && m.t === this.lastT).length;
        } else {
          // 解き直すのは止めた時刻の STOP_TAIL_MS 前から（それより前の手は今の答えのまま。その時刻の状態から始める）
          const until = Math.max(stop.at, stop.until);
          const from = stop.at - STOP_TAIL_MS;
          let k = moves.findIndex((m) => m.t > from);
          if (k < 0) k = moves.length;
          const head = moves.slice(0, k);
          let s0: CubeState = startState;
          for (const m of head) s0 = applyMove(s0, m.move);
          const obs = this.engine.observationLog.filter((o) => o.t > from && o.t <= until);
          const again = decodeOffline(obs, s0, target, until, { ...this.offlineOptions(), startCheck: undefined, tick, ...this.searchHook("stop") });
          const guessed = (ms: DecodedMove[]) => ms.filter((m) => m.inferred).length;
          this.stopTried = `decode-rejected: ${again.method}${again.reachedEnd ? "" : "・届かない"}${again.startState ? "・始まりが違う" : ""}・推定 ${guessed(again.moves)}/${guessed(moves.slice(k))}`;
          if (again.reachedEnd && again.method === "meet" && !again.startState && again.moves.length && guessed(again.moves) <= guessed(moves.slice(k))) {
            const a2 = timesOf(again.moves);
            const end = a2(again.moves.length - 1).end;
            // 揃った所をフレームで見ていない打ち切りより、見て確かめた今の答えを取る（ライブが揃う前に止めた）
            const seenEnd = (m: DecodedMove, lastT: number) => endSeen(m, this.engine.timing(m), lastT);
            const guess = !seenEnd(again.moves[again.moves.length - 1], until) && seenEnd(moves[moves.length - 1], this.lastT);
            if (guess) this.stopTried = "decode-rejected: 揃う前に止めた";
            if (!guess && end <= stop.at + STOP_AFTER_MS && end >= stop.at - STOP_BEFORE_MS) {
              stopCutInfo = { how: "decode", dropped: after };
              this.stopTried = "decode";
              moves = [...head, ...again.moves];
              forced = 0;
            }
          }
        }
      }
    }
    this.method = pieces ? (this.input.pieces === "v1" ? "pieces-v1" : "pieces") : off.method;
    // 届かなかったとき、後ろ向きが終わりから追えていた最後の手（タイムの終わりに使う）
    const tailLast = !solved && off.tail?.length ? off.tail[off.tail.length - 1] : null;
    onPhase?.("timing");
    const timeOf = <T extends DecodedMove>(m: T) => {
      const tm = this.engine.timing(m);
      return { ...m, start: tm?.start ?? m.t0 ?? m.t, end: tm?.end ?? m.t, exact: !!tm?.exact, endExact: !!tm?.endExact, moved: !!tm?.moved };
    };
    // 分かれて読まれた手をまとめ、打ち消し合う手（回転途中の見え方・指の誤読から出た雑音）を除く。状態は変わらない。
    // ただし、どちらも層が動いたのを見つけていて間で止まっていた 2 手は、本当に回した手（無駄な動きも）として残す（separateMotions）
    // 最初・最後にある、それだけで打ち消し合って消える手の並び（U U' など）は、回し始める前・完成した後の読み違い（持ち替えを
    // 手として読んだ）なので除く: 回し始める前は始まりの状態のまま、完成した後は完成のまま。残すと、どちらも「層が動いたのを見た」
    // ときに本当に回した無駄な動きとして残り、タイムの端がそこまで延びる（実物のソルブで、完成した後にキューブを持ち替えた所まで
    // 終わりが 0.25 秒延びた。認識が少し変わるだけで出たり出なかったりした）
    const cancels = (ms: DecodedMove[]) => ms.length > 0 && simplifyMoves(ms).length === 0;
    let lead = 0;
    for (let j = Math.min(moves.length, EDGE_NOISE_MAX); j >= 2 && !lead; j--) if (cancels(moves.slice(0, j))) lead = j;
    let trail = 0;
    for (let j = Math.min(moves.length - lead, EDGE_NOISE_MAX); j >= 2 && !trail; j--) if (cancels(moves.slice(moves.length - j))) trail = j;
    if (lead || trail) moves = moves.slice(lead, moves.length - trail);
    const raw = moves;
    const timings = new Map<DecodedMove, ReturnType<typeof timeOf>>();
    const timed0 = (m: DecodedMove) => {
      let r = timings.get(m);
      if (!r) timings.set(m, (r = timeOf(m)));
      return r;
    };
    // 間の状態を観測がはっきり見ていた同じ面の 2 手もまとめない（seenApart）
    const apartOpts = this.input.seenApart === "off" ? null : (this.input.seenApart ?? SEEN_APART);
    const startOf = Uint8Array.from(off.startState ?? this.input.state) as CubeState;
    const obsLog = apartOpts ? this.engine.observationLog.filter((o) => o.faces.length) : [];
    const seen1 = apartOpts ? seenApart(moves, startOf, obsLog, apartOpts) : null;
    const sameMs = this.input.sameApart === "off" ? undefined : (this.input.sameApart ?? (this.highFps ? SAME_APART_MS : undefined));
    moves = simplifyMoves(moves, (a, b) => separateMotions(timed0(a), timed0(b), sameMs) || !!seen1?.(a, b));
    const turned = this.input.turnMoves !== false && this.pairSteps.length ? movesFromTurns(raw, startOf, turnsOf(this.pairSteps)) : null;
    if (turned) moves = turned.map((x) => x.m);
    this.turnTimes = turned && turned.map((x) => (x.at?.seen ? x.at : null));
    const timed = moves.map(timeOf);
    // 交わる層の手を挟んだ同じ層の 2 手の時刻の順（keepLayerOrder。RefineInput.layerOrder）
    this.layerOrdered = turned || this.input.layerOrder === false ? 0 : keepLayerOrder(timed, isolatedLead(timed, this.inspectUntil));
    const seen2 = apartOpts ? seenApart(timed, startOf, obsLog, apartOpts) : null;
    // インスペクション中に離れて残った最初の手はタイムの端にしない: 手順には残す（状態がつながるように）が inferred にし、時刻は
    // タイムの始まり（次の手の回し始め）に寄せる
    const lead0 = timed.length > 1 ? isolatedLead(timed, this.inspectUntil) : 0;
    // タイムの両端は画素の差で詰める（色の読みより早く動きを拾える）
    const first = timed[lead0];
    const last = timed[timed.length - 1];
    // まとめる前の端の手: 打ち消し合って消えた手（F2 B2 F2 → B2 の最後の F2）も実際に回しているので、タイムはその手の端まで。
    // 層が見えて動いたのをフレームから見つけた手だけ（そうでなければ誤読の雑音かもしれないので、まとめた後の端の手のまま。
    // インスペクション中・完成した後の誤読を打ち消し合う 2 手で説明した仮説の手で、タイムが長くなっていた）
    let rawStart = false;
    let rawEnd = false;
    // まとめる前の端の手の時刻をフレームから決められず、まとめた後の端の手より RAW_SLACK_MS より外にありそうなら、タイムの端は
    // 不確か（F2 B2 F2 → B2 で、最後の F2 を回している間は正面が読めなかった: B2 の終わりを「確定」にすると 276ms 短かった）
    let rawStartUnsure = false;
    let rawEndUnsure = false;
    if (first && !lead0 && raw[0] && raw[0] !== moves[0] && !raw[0].inferred && raw[0].t >= this.inspectUntil) {
      const r = timeOf(raw[0]);
      if (r.exact && r.moved && r.start < first.start) {
        Object.assign(first, { start: refineStart(this.patches, r, r.start, this.engine.colors.refs) ?? r.start, exact: true });
        rawStart = true;
      } else if (!(r.exact && r.moved) && (raw[0].t0 ?? raw[0].t) < first.start - RAW_SLACK_MS) rawStartUnsure = true;
    }
    if (last && raw.length && raw[raw.length - 1] !== moves[moves.length - 1] && !raw[raw.length - 1].inferred) {
      const r = timeOf(raw[raw.length - 1]);
      if (r.exact && r.endExact && r.moved && r.end > last.end) {
        Object.assign(last, { end: refineEnd(this.patches, r, r.end, this.engine.colors.refs) ?? r.end, endExact: true });
        rawEnd = true;
      } else if (!(r.endExact && r.moved) && raw[raw.length - 1].t > last.end + RAW_SLACK_MS) {
        rawEndUnsure = true;
        last.end = Math.max(last.end, raw[raw.length - 1].t);
      }
    }
    let endUncertain = !!last?.inferred;
    // 最初の観測から既にスクランブルの状態と違う（解析の範囲より前に回し始めていた）: 開始は録画から決められない
    const firstObs = this.engine.observationLog.find((o) => o.faces.length);
    const beforeWindow = !!first && !!firstObs && (first.t0 ?? first.t) <= firstObs.t;
    // 離れた手の層が回って止まるのを見ていない: 隠れた手が、違う見え方の所に置かれただけで、本当は次の手のすぐ前かもしれない。見えない最初の手
    // （下の unseenFirstStart）と同じに扱い、確かにしない。最初の観測から違っていた手（案内と違うスクランブル）は別
    const leadUnseen = lead0 === 1 && !(timed[0].exact && timed[0].endExact) && !!firstObs && (timed[0].t0 ?? timed[0].t) > firstObs.t;
    const refs = this.engine.colors.refs;
    // 「どの手か」と「いつか」を分ける: 端の手が inferred（手順を 1 つに決められない: 回す量・見えない区間の並び）でも、その手の層が
    // 動き出して止まったのがフレームから分かれば、その端の時刻は確か（edgeTiming。別の面の手と取り違えていれば層は動かず確かにならない）
    const timingOf = (x: DecodedMove) => this.engine.timing(x);
    let startByLayer = false;
    let endByLayer = false;
    if (first?.inferred && !rawStart) {
      const e = edgeTiming(first, "start", timingOf);
      if (e.sure && e.tm) {
        Object.assign(first, { start: refineStart(this.patches, first, e.tm.start, refs) ?? e.tm.start, exact: true, moved: true });
        startByLayer = true;
      }
    }
    if (last?.inferred && !rawEnd) {
      const e = edgeTiming(last, "end", timingOf);
      if (e.sure && e.tm) {
        Object.assign(last, { end: refineEnd(this.patches, last, e.tm.end, refs) ?? e.tm.end, endExact: true, moved: true });
        endByLayer = true;
        endUncertain = false;
      }
    }
    // 色の読みで静止フレームが見つからなかった（指で層が隠れていた）ときも、観測の時刻を手がかりに画素の差で探す
    if (first && !first.inferred && !rawStart) {
      const s = refineStart(this.patches, first, first.start, refs);
      if (s !== null) Object.assign(first, { start: s, exact: true });
    }
    if (last && !last.inferred && !rawEnd) {
      const e = refineEnd(this.patches, last, last.end, refs);
      if (e !== null) Object.assign(last, { end: e, endExact: true });
    }
    // 最初（最後）にある同じ軸の手のまとまりに両方の面の手があれば（D' U' など）、反対の面の層の動きも見る。
    // 同じ軸の手は順番を入れ替えても同じ状態になるので、間の状態が見えない（速い・指で隠れた）と「U D' U2」が
    // 「D' U'」と読まれ、本当は先に動いた U の層を見落とす。まとまりに反対の面の手がなければ、その層は動いていない
    if (!turned && first && !first.inferred && !rawStart && bothFacesAt(timed, lead0, 1)) {
      const o = this.opposite(first);
      const tm = this.engine.timing(o);
      if (tm?.moved) {
        const s = refineStart(this.patches, o, tm.start, refs) ?? tm.start;
        if (s < first.start && s > first.start - OPPOSITE_WINDOW_MS) Object.assign(first, { start: s, exact: true });
      }
    }
    if (!turned && last && !last.inferred && !rawEnd && bothFacesAt(timed, timed.length - 1, -1)) {
      const o = this.opposite(last);
      const tm = this.engine.timing(o);
      if (tm?.moved) {
        const e = refineEnd(this.patches, o, tm.end, refs) ?? tm.end;
        if (e > last.end && e < last.end + OPPOSITE_WINDOW_MS) Object.assign(last, { end: e, endExact: true });
      }
    }
    let endByLooks = false;
    if (last?.inferred && solved) {
      // 最後の手が見えていない（完成にたどり着くために足した手）: 直接見えた最後の手の後で、
      // 完成して見え始めたフレームを回し終わりとする（層の動きで決まっていればそちら）
      const seen = [...timed].reverse().find((m) => !m.inferred);
      const after = seen ? seen.end : this.input.from;
      const i = this.looks.findIndex((x, k) => x.t > after && x.solved && this.looks[k + 1]?.solved !== false);
      endByLooks = i > 0;
      if (i > 0 && !endByLayer) {
        last.end = (this.looks[i - 1].t + this.looks[i].t) / 2;
        last.start = Math.min(last.start, last.end);
        endUncertain = false;
      }
    }
    // 止めた時刻で打ち切った（stopCut）のに、最後の手の回し終わりが層の動きから決まらない（IMG_5049: 上の層が見えにくい向きで、
    // 回し終わりの後のフレームはほとんど読めない）: 回し始めがフレームから決まっていて、ライブが揃いを見た時刻（stop.at）がその
    // STOP_END_SPAN_MS 以内なら、回し終わりはその間にある。間の真ん中にする（誤差は間の半分まで）
    let endApproxMs: number | undefined;
    if (stopCutInfo && stop && last && !last.inferred && !last.endExact && last.exact && solved) {
      const from = Math.max(last.start, timed.length > 1 ? timed[timed.length - 2].end : last.start);
      if (stop.at >= from && stop.at - from <= STOP_END_SPAN_MS) {
        last.end = (from + stop.at) / 2;
        last.endExact = true;
        endApproxMs = Math.round(stop.at - from);
        endByLooks = true;
      }
    }
    // 完成までつながらなかった: 終わりの時刻は、後ろ向きに追えた最後の手の回し終わり（フレームから決まったときだけ確か）
    let gapEnd: number | null = null;
    let gapEndSure = false;
    if (tailLast) {
      const r = timeOf(tailLast);
      const e = tailLast.inferred ? null : refineEnd(this.patches, tailLast, r.end, refs);
      gapEnd = e ?? r.end;
      gapEndSure = !tailLast.inferred && (e !== null || r.endExact);
    }
    if (first) first.start = clampEarlyStart(first.start, first.end, first.exact, this.inspectUntil);
    this.edgeInfo = { startByLayer, endByLayer, endByLooks };
    for (let i = 0; i < lead0; i++) Object.assign(timed[i], { inferred: true, start: first.start, end: first.start, exact: false });
    const repeats = turned ? timed : mergeQuickRepeats(timed, undefined, undefined, (a, b) => separateMotions(a, b, sameMs) || !!seen2?.(a, b));
    const merged = repeats.map((m) => ({ move: m.move, orient: m.orient, start: m.start, end: Math.max(m.start, m.end), exact: m.exact, ...(m.inferred ? { inferred: true } : {}) }));
    // confirmCheck: 時刻・手順は変えず、確定の手に推定の印を付ける（all: 全部・fine: 1 回目の前向きの最良と違う区間にかかる手）。端の手に
    // 付けても、端の時刻の確かさは今の流れのまま（画素の差 refineEnd で確かになった端も確かのまま）。edgeTiming（側面のマスで層の動きを
    // 見た）だけで決めると、7 本中 5 本で終わりが不確かになった（docs/history.md の「偽の確定の確かめ」）。調べるために、edgeTiming で
    // 確かにならない端の手に印を付けた数を残す（confirmEdges）
    this.confirmEdges = { start: false, end: false };
    this.meetLostChecked = 0;
    this.meetLostSpans = [];
    const ml = this.input.meetLost === undefined ? MEET_LOST : this.input.meetLost === "off" ? null : this.input.meetLost;
    if (ml && !pieces && off.method === "meet" && off.backLostT && merged.length) {
      const joinAt = this.engine.observationLog.filter((o) => o.faces.length)[off.meetAt]?.t ?? Number.POSITIVE_INFINITY;
      const T = off.backLostT;
      const gap = ml.gap ?? 300;
      const ms = this.highFps ? (ml.highFpsMs ?? ml.ms) : ml.ms;
      const spans: { from: number; to: number }[] = [];
      for (let i = 0; i < T.length; ) {
        let j = i;
        while (j + 1 < T.length && T[j + 1] - T[j] <= gap) j++;
        if (j - i + 1 >= ml.run) spans.push({ from: T[i] - ms, to: T[j] + ms });
        i = j + 1;
      }
      this.meetLostSpans = spans;
      for (const m of merged)
        if (!m.inferred && m.end >= joinAt && spans.some((x) => m.start < x.to && m.end > x.from)) {
          (m as { inferred?: boolean }).inferred = true;
          this.meetLostChecked++;
        }
    }
    if (check && merged.length) {
      const spans = check === "fine" ? this.unsupportedSpans(off.startState ?? Uint8Array.from(this.input.state), timed) : null;
      const hit = (a: number, b: number) => !spans || spans.some((x) => a < x.to && b > x.from);
      for (const m of merged)
        if (!m.inferred && hit(m.start, m.end)) {
          (m as { inferred?: boolean }).inferred = true;
          this.confirmChecked++;
        }
      if (first && !first.inferred && !lead0 && hit(first.start, first.end)) this.confirmEdges.start = !edgeTiming(first, "start", timingOf).sure;
      if (last && !last.inferred && gapEnd === null && hit(last.start, last.end)) this.confirmEdges.end = !edgeTiming(last, "end", timingOf).sure;
    }
    // 層の回しの読みで回るのを見た手（turnMoves で突き合わせた手）は、前後の手も見えていれば推定にしない。見えない手に挟まれた 1 手は、
    // 手順の候補がいくつもある所にたまたま合っただけかもしれない（213651 の最後の PLL）
    const at = this.turnTimes;
    if (at)
      merged.forEach((m, i) => {
        if (i >= lead0 && at[i] && at[i - 1] !== null && at[i + 1] !== null) delete m.inferred;
      });
    this.curveLastEnd = null;
    this.curveFirstStart = null;
    this.pairStart = this.pairEnd = null;
    const res: RefineResult = {
      moves: merged,
      solved,
      start: merged.length ? (lead0 ? first.start : merged[0].start) : null,
      end: gapEnd ?? (merged.length ? merged[merged.length - 1].end : null),
      ...(gapEnd !== null ? { gapped: true } : {}),
      ...(off.startState ? { startState: Array.from(off.startState) } : {}),
      frames: this.frames,
      status: (this.forward?.fwd ?? this.backupDecoder()).status,
      inferred: merged.filter((m) => m.inferred).length,
      forced,
      method: this.method,
      decodeStage: stage,
      // 端の手の層が見えず、時刻をフレームから決められなかった（観測の時刻のまま）ときも不確か。見えない層（低く構えて U・B が
      // 写らないなど）の手は、観測の時刻が数百 ms ずれることがある
      startUncertain: (!!first?.inferred && !startByLayer) || beforeWindow || !first?.exact || rawStartUnsure || leadUnseen,
      endUncertain: gapEnd !== null ? !gapEndSure : endUncertain || (!!last && !last.inferred && !last.endExact) || rawEndUnsure,
      startMoveInferred: !!first?.inferred || (!!merged.length && !!merged[0].inferred && !!check),
      endMoveInferred: !!last?.inferred || (!!merged.length && !!merged[merged.length - 1].inferred && !!check),
      ...(stopCutInfo ? { stopCut: stopCutInfo } : {}),
      ...(endApproxMs !== undefined ? { endApproxMs } : {}),
      raw: timed.map((m) => ({ move: m.move, t0: m.t0, t: m.t, start: m.start, end: m.end, inferred: m.inferred })),
      ...(quick ? { quick: true } : {}),
      ...(quick ? {} : this.motionOf(merged, off.startState ?? this.input.state)),
    };
    // timeByCurves（motionOf の中）が、最後の手の層が答えより後まで回っていたのを見つけた: タイムの終わりもそこへ
    if (this.curveLastEnd !== null && gapEnd === null && res.end !== null && this.curveLastEnd > res.end) {
      res.end = this.curveLastEnd;
      merged[merged.length - 1].end = this.curveLastEnd;
    }
    // 最初の手の回し始めが決まらなかったのが、その手の層の回転から決まった（インスペクション中の離れた手・推定・範囲の前からの手・打ち消し合って消えた手には使わない）
    if (!turned && this.curveFirstStart !== null && res.start !== null && this.curveFirstStart < res.start && !first.exact && !lead0 && !beforeWindow && !rawStart && !rawStartUnsure) {
      res.start = merged[0].start = this.curveFirstStart;
      merged[0].exact = true;
      res.startUncertain = false;
    }
    if (this.pairStart !== null && res.start !== null && !lead0 && !beforeWindow && !rawStart && !rawStartUnsure && !merged[0].inferred) {
      res.start = merged[0].start = Math.min(this.pairStart, merged[0].end);
      merged[0].exact = true;
      if (turned) res.startUncertain = false; // 回り始めから途切れずに見えた
    }
    if (this.pairEnd !== null && res.end !== null && gapEnd === null && !rawEnd && !rawEndUnsure && !merged[merged.length - 1].inferred) {
      const m = merged[merged.length - 1];
      res.end = m.end = Math.max(this.pairEnd, m.start);
    }
    // 最初の手がどのフレームにも見えていないと、時刻は観測が変わったところ（次の手の後）になる。交わる層は回し終わらないと回せないので、次の手の前に置く。
    // 見て決めた時刻ではないので、不確かのまま（一部推定）
    if (res.startUncertain && res.start !== null && (!lead0 || leadUnseen) && !beforeWindow && !rawStart) {
      const s = unseenFirstStart(merged, this.inspectUntil);
      if (s !== null) {
        res.start = merged[0].start = s;
        merged[0].end = Math.min(merged[0].end, merged[1].start);
      }
    }
    return res;
  }

  // 見えた通りの 3D 再生の材料（格子の追跡 RefineInput.lattice があるとき）。作るのに PC で 1 本 0.5 秒かかる
  // なので、deferMotion なら当てはめが見た傾きの仮の材料で先に返し（motionPending）、本物は後で fullMotion で作る
  deferMotion = false;
  private motionArgs: { moves: RefinedMove[]; start: CubeState | number[] } | null = null;
  private motionOf(moves: RefinedMove[], start: CubeState | number[]): Pick<RefineResult, "motion" | "motionPending"> {
    if (!this.latticeReader) return {};
    this.motionArgs = { moves, start };
    if (this.input.curveTiming ?? this.highFps) this.timeByCurves(moves, start);
    if (this.pairSteps.length && this.input.pairTiming !== false) this.timeByPair(moves);
    if (!this.deferMotion) return { motion: this.fullMotion()! };
    return { motion: buildMotion(this.motionFrames(), moves, start, { ...this.motionOptions(), fill: false }, this.latticeReader.cam), motionPending: true };
  }
  curveTimed = 0;
  layerOrdered = 0;
  private curveLastEnd: number | null = null;
  private curveFirstStart: number | null = null;
  // RefineInput.curveTiming: 層の進み（測り直す前の材料）の始めと終わりで手の時刻を直す。タイムの端（最初と最後の手）は変えない
  private timeByCurves(moves: RefinedMove[], start: CubeState | number[]): void {
    const facing = new Map<number, number>();
    const mo = buildMotion(this.motionFrames(), moves, start, { ...this.motionOptions(), fill: false, answerRedo: null, facing, lastPad: LAST_CURVE_MS, firstPad: FIRST_CURVE_MS }, this.latticeReader!.cam);
    // タイムの終わり: 最後の手の層の回転を、答えの回し終わりの後 LAST_CURVE_MS まで見て、1/4 の倍数近くまで回り切ったのが答えより後なら
    // そこを回し終わりにする（遅らせるだけ。手の時刻の早すぎる「確定」をなくす: 15.65 秒の実機で最後の B' が 86ms 早かった）
    this.curveFirstStart = moves.length && !moves[0].inferred ? firstCurveStart(mo.curves.find((x) => x.i === 0)?.pts, moves[0].start, this.motionFrames()) : null;
    this.curveLastEnd = null;
    const li = moves.length - 1;
    if (li > 0 && !moves[li].inferred) {
      const c = mo.curves.find((x) => x.i === li);
      const p = c?.pts[c.pts.length - 1];
      if (p && p[0] > moves[li].end && p[1] >= LAST_CURVE_DONE && p[1] <= 2 - LAST_CURVE_DONE / 2) this.curveLastEnd = p[0];
    }
    if (this.turnTimes) return; // 途中の手は、突き合わせた回しの時刻（timeByPair）
    for (const c of mo.curves) {
      if (c.i === 0 || c.i === moves.length - 1) continue;
      const m = moves[c.i];
      const t1 = c.pts[c.pts.length - 1][0];
      const s = (facing.get(c.i) ?? -1) > CURVE_FACING ? c.pts[0][0] : m.start;
      if (t1 <= s) continue;
      m.start = s;
      m.end = t1;
      this.curveTimed++;
    }
  }
  private turnTimes: (PairTime | null)[] | null = null; // turnMoves で突き合わせた、見えた回しの時刻
  pairTimed = 0; // 層の回しの読みで時刻を直した手
  private pairEnd: number | null = null;
  private pairStart: number | null = null;
  // RefineInput.pairTiming: 手の時刻を、層の回しの読み（layerPair.ts）で見えた回し始めと回し終わりに直す。タイムの端は、今の答えから
  // PAIR_EDGE_MS より離れたら使わない（取り違えた手で端を動かさない）
  private timeByPair(moves: RefinedMove[]): void {
    const at = this.turnTimes ? fitUnseen(moves, this.turnTimes) : pairTimes(moves, turnsOf(this.pairSteps));
    this.pairTimed = at.filter(Boolean).length;
    this.pairStart = this.pairEnd = null;
    moves.forEach((m, i) => {
      const x = at[i];
      if (!x) return;
      if (i > 0) m.start = x.start;
      else if (x.seen && Math.abs(x.start - m.start) <= PAIR_EDGE_MS) this.pairStart = x.start;
      if (i < moves.length - 1) m.end = Math.max(x.end, m.start + 1);
      else if (x.seen && Math.abs(x.end - m.end) <= PAIR_EDGE_MS) this.pairEnd = x.end;
    });
  }
  // 四角ありの 2 つ目の当てはめ（RefineInput.latticeQuads）があればそちら
  private motionFrames() {
    const lr = this.latticeReader!;
    return lr.motionLog.length ? lr.motionLog : lr.log;
  }
  private motionOptions(): MotionOptions {
    if (this.input.layerRedo === false) return { ...DEFAULT_MOTION, redo: null };
    return this.latticeReader?.motionLog.length ? { ...DEFAULT_MOTION, redo: { ...DEFAULT_REDO, turnFrames: true } } : DEFAULT_MOTION;
  }
  fullMotion(): MotionTrack | null {
    const a = this.motionArgs;
    if (a && this.latticeReader && this.input.answerMotion !== false) return answerMotion(this.latticeReader.log, a.moves, a.start, this.latticeReader.cam);
    return a && this.latticeReader ? buildMotion(this.motionFrames(), a.moves, a.start, this.motionOptions(), this.latticeReader.cam) : null;
  }
}

// 見えていない最初の手の回し始め（直す必要がなければ null）: 交わる層を回す次の手の回し始めがフレームから決まっているのに、それより前に始まって
// 終わる長さがないとき、次の手の回し始めの UNSEEN_LEAD_MS 前（ソルブの始まりより前にはしない）
export function unseenFirstStart(moves: { move: number; start: number; exact?: boolean }[], from: number): number | null {
  const [a, b] = moves;
  if (!a || !b || a.exact || !b.exact || moveFace(a.move) % 3 === moveFace(b.move) % 3) return null;
  const s = Math.max(from, b.start - UNSEEN_LEAD_MS);
  return s < a.start ? s : null;
}

// 最初の手の回し始めを、当てはめが見た層の回転から（決まらなければ null）: 答えの回し始めまで途切れずに続く回転をさかのぼり、ほぼ 0° から見えていて、
// その前にどの層も止まっていたときだけ
export function firstCurveStart(pts: number[][] | undefined, start: number, frames: { t: number; turn?: unknown; markers?: unknown[] }[]): number | null {
  if (!pts || pts.length < 3) return null;
  // pts[0] は進み 0 に延ばした点（cleanCurve）なので、見えた最初の点は pts[1]
  let k = pts.findIndex((p) => p[0] >= start);
  if (k < 0) k = pts.length - 1;
  if (k < 2 || Math.abs(pts[k][0] - start) > FIRST_CURVE_GAP_MS) return null;
  while (k > 1 && pts[k][0] - pts[k - 1][0] <= FIRST_CURVE_GAP_MS) k--;
  const [t, u] = pts[k];
  if (k !== 1 || u > FIRST_CURVE_FROM) return null;
  const before = frames.filter((f) => f.t < t - 0.06 && f.t >= t - FIRST_CURVE_STILL_MS); // 点の時刻は 0.1ms に丸めてある
  if (before.length < 5 || before.some((f) => f.turn || (f.markers?.length ?? 0) < 4)) return null;
  return (before[before.length - 1].t + t) / 2; // 止まっていた最後のフレームと、回り始めたフレームの間
}

// 画素を写す（飛ばしたフレームを取っておく。古いものの入れ物を使い回す）
function copyImage(img: PixelSource, reuse?: PixelSource): PixelSource {
  const data = reuse && reuse.data.length === img.data.length ? (reuse.data as Uint8ClampedArray) : new Uint8ClampedArray(img.data.length);
  data.set(img.data);
  return { data, width: img.width, height: img.height } as PixelSource;
}
