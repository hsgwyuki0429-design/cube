// 1 フレームの処理: ArUco マーカー（各ステッカーに色付きのマーカー）を検出して見えている面を組み立て、各セルの色（代表色の Lab）・
// ステッカーの ID・読みの確からしさを返す（src/vision/arucoFrame.ts）。Worker とテストの両方から使う（OpenCV のオブジェクトは呼び出し側が渡す）
import { stickerScheme } from "../aruco/codes";
import type { FaceLayer } from "../aruco/cube";
import type { Marker } from "../aruco/detect";
import { processAruco } from "./arucoFrame";
import type { Lab } from "./color";
import { type Mat3, type Pt, applyH } from "./homography";
import type { CV, PixelSource } from "./image";
import type { FrameReading } from "../track/observer";
import type { SightFace } from "../track/sight";
import type { TurnSnapshot } from "../track/types";
import { setLensFocal } from "./pose";

export interface PipelineConfig {
  // ステッカーの符号の種類（src/aruco/codes.ts）。unique54: 3×3 の 54 種類（マスごとに違う）、aruco12: 3×3 の 12 種類、
  // aruco: 最初に印刷した 4×4 の 54 種類
  stickers: "unique54" | "aruco12" | "aruco";
  lensFocal?: number; // レンズの焦点距離 ÷ 画像の長辺（0.5・2 倍のときだけ。なければスマホの広角の仮定: src/vision/pose.ts）
  arucoThorough?: boolean; // 精密解析（縮めない・マーカーを追わない・既定では二値化の窓を細かく試し、読めなかったマスを読み直す）
  // 二値化の窓を細かく試す（src/aruco/detect.ts の THOROUGH_PARAMS。省略時は arucoThorough と同じ）
  arucoFineWindows?: boolean;
  // 組み立てた面の読めなかったマスを、切り出して拡大して読み直す数（再認識。src/aruco/reread.ts）。
  // 省略時はライブ 0（読み直さない）・精密解析（arucoThorough）は全部
  arucoReread?: number;
  // 先に読み直すマス（カメラフレームの slot * 9 + cell）。追跡が未確定・推定とみているマス（TrackerEngine.cellBelief）
  focus?: number[];
  // それでも読めなかったマスを色で補う（既定 true。src/aruco/colorFill.ts）
  arucoColorFill?: boolean;
  // ID が読めなかったマスに、直前のフレームの同じマスのステッカーを引き継ぐ（既定 true。src/aruco/idTrack.ts）
  arucoIdTrack?: boolean;
  // 直前のフレームのマーカーの周りだけを切り出して検出する（本体のライブと精密解析。src/vision/arucoFrame.ts）
  arucoRegion?: boolean;
  // ステッカーの中のマーカーの配置（src/aruco/design.ts の key。standard = 今の 1 個。half・third は比べる用）
  arucoDesign?: string;
  // シールの貼った位置（src/aruco/placed.ts）。精密解析が録画を JS で読むときに、当てはめに渡す四隅を直す（Swift の読みは Swift が直して送る）
  placement?: number[];
  // 回転途中の形状認識で回している層と角度を求め、追跡の手がかりにする（既定 true。src/aruco/turn.ts）
  arucoTurn?: boolean;
  // 回転途中の形状認識を、層が回っていそうなフレーム（面の格子から外れたマーカーが 2 枚以上か、層を分けた面がある）だけに掛ける。
  // 値は外れたとみなすずれ（マスの間隔に対する割合）。省略時は全部のフレーム（src/vision/arucoFrame.ts の turnFor）
  arucoTurnGate?: number;
  // 回転途中の形状認識の角度を粗く探す刻み（度。省略時 3。大きくすると軽くなる: src/aruco/turn.ts の TurnOptions.step）
  arucoTurnStep?: number;
  // マーカーが大きく映っていたら、切り出しを半分に縮めて検出する（既定 true。src/vision/arucoFrame.ts）
  arucoShrink?: boolean;
  // ライブ: 検出せずに前のフレームのマーカーを追う（src/aruco/markerTrack.ts。精密解析では使わない）
  arucoTrack?: boolean;
  // 組み立てた面の読めなかったマスを、マーカーのマスの明暗を直接読んで埋める（src/aruco/gridRead.ts。ライブは追えなかったマーカーの
  // 代わりにも使い、検出を省く）
  arucoGrid?: boolean;
  // ライブ: 格子で読めたら検出を省く（既定 true）。false なら毎フレーム（直前の範囲で）検出し、組み立てた面を格子で読む。
  // "merge" はそれに覚えている面の格子で読んだマーカーも足す
  arucoGridTrack?: boolean | "merge";
  // 面の割り当ての入れ替わり（slotJump）のフレームを捨てる（既定 true）。"ordered" は認識の中では見ず、撮った順に結果を受け取る所で
  // orderedSlotJump（src/vision/arucoFrame.ts）が見る（ライブの Worker 2 つ: vision.worker.ts の追跡）
  arucoSlotJump?: boolean | "ordered";
  // ライブ: 面の割り当てで捨てたフレーム（面の割り当ての入れ替わり・正面なし）の面も、スロットなしの見え方として残す
  // （FrameResult.unslotted。ソルブ中のライブの状態の推定だけが使う: src/track/liveState.ts）
  arucoUnslotted?: boolean;
  // 検出だけして面を組まない（精密解析のキューブ当てはめだけで読む: RefineInput.lattice = "only"）
  arucoDetectOnly?: boolean;
  // 専用の検出（src/aruco/quadDetect.ts。OpenCV を使わない）。true か、その設定
  arucoQuad?: boolean | Partial<import("../aruco/quadDetect").QuadOptions>;
  // 枠なしのシール（design.bare）を Web 版で読む（src/aruco/bareRead.ts）。あれば上の検出・面の組み立ては使わない
  bare?: import("../aruco/bareRead").BareConfig;
}

export const DEFAULT_PIPELINE: PipelineConfig = { stickers: "unique54" };

// 1 フレームの結果を、追跡エンジン（TrackerEngine.push）に渡す読みにする
export function frameReading(t: number, r: FrameResult): FrameReading {
  return { t, faces: r.faces.map((f) => ({ slot: f.slot, labs: f.labs, valid: f.valid, weight: f.weight, spread: f.spread, masked: f.masked, ids: f.ids, shift: f.shift, ...(f.shift ? { spin: gridSpin(f.H) } : {}) })), turn: r.turn };
}

// 面の格子の画像の中の向き（度。−45〜45: 90° ごとの区別はない）。面の真ん中での列の向きと、行の向きを −90° 回したものの平均
// （4 倍の角で足すので、格子の当て方が 90° 入れ替わっても続く）。カメラを向いた面を回す手の時刻に使う（src/track/timing.ts の faceTurnTiming）
export function gridSpin(H: Mat3): number {
  const c = applyH(H, 1.5, 1.5);
  const a = applyH(H, 2.5, 1.5);
  const b = applyH(H, 1.5, 2.5);
  const ax = Math.atan2(a[1] - c[1], a[0] - c[0]);
  const by = Math.atan2(b[1] - c[1], b[0] - c[0]) - Math.PI / 2;
  const deg = (Math.atan2(Math.sin(4 * ax) + Math.sin(4 * by), Math.cos(4 * ax) + Math.cos(4 * by)) * 45) / Math.PI;
  return Math.round(deg * 10) / 10;
}

export interface DetectedFace {
  slot: number; // カメラフレームの面（0 上 / 1 右 / 2 正面 / 3 下 / 4 左）
  rot: number; // 格子の回転（組み立てた面は常に 0）
  held?: boolean; // 1 列・1 枚の面（外枠は推定。3D の傾きの計算には使わない）
  H: Mat3; // 面の座標（x = 列・y = 行、0〜3）→ 画像
  found: number; // 色の分かったマス
  labs: Lab[];
  spread: number[];
  valid: boolean[];
  weight: number[]; // セルの読みの確からしさ
  masked: boolean[];
  ids?: number[]; // 読んだステッカーの ID（揃った状態での facelet 番号。-1 = 不明。54 種類の符号のとき）
  layer?: FaceLayer; // 回している途中の層（外側の 1 列）の格子。H は残りの 2 列（本体）の格子
  shift?: ([number, number] | null)[]; // 読んだマーカーの本体の格子からのずれ（マスの間隔 = 1。手の時刻の判定: src/track/timing.ts）
  marker?: number; // 仮想のマーカー（今の配置の 1 個）の辺（マスの間隔 = 1）。ステッカーの辺 = これ / 0.84
}

export interface FrameResult {
  faces: DetectedFace[];
  quads: Pt[][]; // 検出したマーカーの四隅（デバッグ表示用）
  turn?: TurnSnapshot; // 回転途中の形で見えた層の回転（前のフレームからのつながり）
  // 面の割り当てで捨てたフレームの面（arucoUnslotted のときだけ）。スロットは当てにならないので、置き方をセンターの ID と面の接し方で
  // 決める読み（ソルブ中のライブの状態の推定）だけに使う
  unslotted?: SightFace[];
}

// memory: フレームの間で引き継ぐもの（キューブの傾き・ID なし追跡・直前のマーカーの範囲）の入れ物。同じ映像には同じものを渡す
// detected: 別の Worker で検出しておいたマーカー（精密解析の並列化。省略時はここで検出する）
export function processFrame(cv: CV, img: PixelSource, t: number, config: PipelineConfig, memory: object, detected?: Marker[]): FrameResult {
  setLensFocal(config.lensFocal);
  return processAruco(cv, img, t, memory, stickerScheme(config.stickers), !!config.arucoThorough, {
    reread: config.arucoReread,
    focus: config.focus,
    colorFill: config.arucoColorFill,
    idTrack: config.arucoIdTrack,
    region: config.arucoRegion,
    design: config.arucoDesign,
    turn: config.arucoTurn,
    turnGate: config.arucoTurnGate,
    turnStep: config.arucoTurnStep,
    shrink: config.arucoShrink,
    track: config.arucoTrack,
    grid: config.arucoGrid,
    gridTrack: config.arucoGridTrack,
    slotJump: config.arucoSlotJump,
    fineWindows: config.arucoFineWindows,
    quad: config.arucoQuad,
    unslotted: config.arucoUnslotted,
    detectOnly: config.arucoDetectOnly,
  }, detected);
}
