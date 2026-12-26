// メインスレッド ⇄ 認識 Worker のメッセージ
import type { StickerScheme } from "../aruco/codes";
import type { Marker } from "../aruco/detect";
import type { DetectHint } from "./arucoFrame";
import type { EngineOptions, TrackUpdate } from "../track/engine";
import type { LiveStop } from "../track/stopCut";
import type { MotionTrack } from "../track/shape/latticeMotion";
import type { Lab } from "./color";
import type { Pt } from "./homography";
import type { DetectedFace, PipelineConfig } from "./pipeline";
import type { Recording } from "./recorder";
import type { ForwardShow, RefineInput, RefineResult } from "./refine";
import type { VideoFileInfo } from "./videoFile";

export type ToWorker =
  | { type: "init"; opencv?: boolean } // opencv: false なら OpenCV を読み込まない（専用の検出だけを使う。本体のステッカー）
  | { type: "config"; config: Partial<PipelineConfig> }
  // seq: 送った順の通し番号（認識を Worker 2 つで交互に処理するとき、追跡はこの順に入れる）
  // bitmap は VideoFrame のこともある（?solveload=vframe: 縮めるのを Worker で。w・h = 縮めた大きさ）
  | { type: "frame"; id: number; t: number; bitmap: ImageBitmap | VideoFrame; seq?: number; w?: number; h?: number; ref?: Uint8Array }
  // 補助の Worker: 認識だけして結果を返す（追跡はしない）
  | { type: "recognize"; id: number; t: number; bitmap: ImageBitmap | VideoFrame; seq: number; w?: number; h?: number; ref?: Uint8Array }
  // 主の Worker へ: 補助の Worker の認識結果（seq の順に追跡に入れる）・補助が処理しなかったフレーム
  | { type: "foreign"; id: number; seq: number; t: number; width: number; height: number; result: RecognizedFrame; procMs: number }
  | { type: "foreign-skip"; seq: number }
  // 当てはめたキューブを映像に重ねて描く（FrameMessage.fit を付ける）か
  | { type: "live-fit"; on: boolean }
  | { type: "track-start"; state: number[]; refs: Lab[]; options: Partial<EngineOptions>; orients?: number[] }
  | { type: "track-options"; options: Partial<EngineOptions> }
  | { type: "track-reset"; state: number[]; orients?: number[] }
  | { type: "track-stop" }
  | { type: "track-query"; id: number }
  | { type: "live-log"; id: number; from?: number } // from: この時刻から通し直せる分だけ（LiveLog.toJSON）
  // 1 秒ごとの処理の様子（src/app/perfLog.ts）: この Worker の忙しさ・処理した枚数の累計
  | { type: "perf"; id: number }
  | { type: "refine"; id: number; recording: Recording; input: RefineInput }
  // 追跡を精密解析の結果に乗り換える（t までを解き直した状態・姿勢・手順。keep はそれより前からあった手の数）
  // ソルブ中から進める精密解析: 録画の増えた分を少しずつ渡し、最後に終わりの時刻と状態を渡して結果をもらう
  // inspection: インスペクションから始める解析（タイマー）。stream-solving が届くまでのフレームは間引く
  | { type: "stream-feed"; id: number; input?: RefineInput; recording: Recording; inspection?: boolean }
  // 回し始めた（リアルタイムの開始の判定）: 時刻 from から後のフレームは全部処理する
  | { type: "stream-solving"; id: number; from: number }
  // ソルブ中の重さの配り方（src/app/controller.ts の SOLVE_LOAD）: duty = 処理していた時間の割合の上限（1 = 制限なし）・
  // lazy = インスペクションの間引きで処理しないフレームを画素にしない
  | { type: "stream-duty"; id: number; duty: number }
  | { type: "stream-lazy"; id: number }
  | { type: "stream-end"; id: number; to: number; target: number[] | null; stop?: LiveStop }
  // ライブの Worker が読んだフレーム（RefineInput.liveFeed: ソルブ中はこれを追跡に入れる）
  | { type: "stream-live"; id: number; frames: LiveRead[] }
  // Swift が読んだフレーム（RefineInput.native。src/track/shape/latticeWire.ts の書き方・撮影時刻 ms。offsetMs を足すとアプリの時間軸）
  | { type: "stream-native"; id: number; data: Float64Array; offsetMs: number }
  // ライブも Swift の読みで回す（?nativelive=1）: 当てはめた読み（src/track/shape/latticeWire.ts）。Worker が間引いて追跡に入れる
  // all: 間引いた残りも 8 本の多数決（EngineOptions.liveTeam）に入れる
  | { type: "native-live"; data: Float64Array; offsetMs: number; gapMs: number; all: boolean }
  | { type: "stream-cancel"; id: number }
  // フリーで完成した（時刻 t に状態 target）: そこまでを前後から解き直す
  // 動画ファイル（スロー撮影など）を精密解析する。target: 最後の状態（タイマーなら完成。分からなければ null）
  | { type: "video-refine"; id: number; file: Blob; input: RefineInput; target: number[] | null; options: VideoRefineOptions }
  | { type: "video-cancel"; id: number }
  // 検出だけ（精密解析の並列化: src/vision/detectPool.ts）
  | { type: "detect"; id: number; img: { data: Uint8ClampedArray; width: number; height: number }; hint: DetectHint | null; scheme: StickerScheme; design: string; thorough: boolean; quad?: boolean | Partial<import("../aruco/quadDetect").QuadOptions> };

export interface VideoRefineOptions {
  maxSide: number; // 長辺をこれに縮める
  captureFps?: number; // 撮影した fps（スロー再生用に書き出された動画の時刻を実際の時間に直す）
  maxFps: number; // 解析するフレームの間隔の上限（実際の時間で）
}

// ライブの Worker が読んだフレーム（精密解析に渡す: RefineInput.liveFeed）。markers・width・height は share のとき（キューブ当てはめに使う）
export interface LiveRead {
  t: number;
  faces: DetectedFace[];
  markers?: LiveMarker[];
  width?: number;
  height?: number;
}
// ライブが検出したマーカー（ID・四隅・辺の長さだけ）
export interface LiveMarker {
  id: number;
  corners: number[];
  side: number;
}

// 補助の Worker の認識結果（FrameResult と同じ形）
export interface RecognizedFrame {
  faces: DetectedFace[];
  quads: Pt[][];
  turn?: import("../track/types").TurnSnapshot;
  markers?: LiveMarker[]; // このフレームで検出したマーカー（精密解析のキューブ当てはめに渡す）
}

export interface FrameMessage {
  type: "frame";
  id: number;
  t: number;
  width: number;
  height: number;
  faces: DetectedFace[];
  quads: Pt[][];
  procMs: number;
  track?: TrackUpdate;
  // 面ごとに読んだステッカーの ID・マーカーの向き・面の外枠（src/track/sight.ts）。タイマーの開始と停止を ID で見る（src/app/startDetect.ts・
  // stopDetect.ts）。スロットがありえないフレームも入れる
  sight?: import("../track/sight").SightFrame;
  // キューブの連続的な姿勢: R = カメラフレームに揃ったキューブ → 実際、orient = このフレームの離散的な姿勢。
  // キューブ固定フレーム → カメラの回転は R · ORIENTATIONS[orient]
  pose?: { R: number[]; err: number; orient: number };
  foreign?: boolean; // 補助の Worker が認識したフレーム（主の Worker が追跡して送った）
  native?: boolean; // Swift の読みから作ったフレーム（?nativelive=1。カメラのフレームを送ったのではない）
  dropped?: boolean; // スロットがありえないとして追跡に何も見えなかったとして渡したフレーム（src/track/slotCheck.ts）
  // キューブの周りと画面全体の明るさ（撮り方の案内: src/app/captureAdvice.ts。主の Worker が 250ms に 1 回ほど）
  light?: { cube: number; frame: number };
  fit?: import("../track/shape/liveFit").LiveFit | null; // このフレームに当てはめたキューブ（live-fit がオンのときだけ）
  markers?: LiveMarker[]; // このフレームで検出したマーカー（精密解析がライブの読みを使うとき、キューブ当てはめに渡す: RefineInput.liveFeed の share）
}

export type FromWorker =
  | { type: "ready"; ms: number; opencv: boolean }
  | { type: "error"; message: string }
  | FrameMessage
  // 間引いた残りのフレームで 3D に出す手順か状態が変わった（8 本の多数決。フレームの結果ではない: 開始・停止の判定には使わない）
  | { type: "live-show"; track: TrackUpdate }
  | { type: "track-snapshot"; id: number; track: TrackUpdate | null }
  | { type: "live-log"; id: number; log: unknown }
  | { type: "perf"; id: number; perf: import("../app/perfLog").WorkerPerf }
  // 受け取った VideoFrame を描けなかった（そのフレームは frame-skipped も送る。本体は以後 VideoFrame を使わない）
  | { type: "vframe-failed"; message: string }
  // 枠なしのシール（Web 版。src/aruco/bareRead.ts）: 貼った位置を覚える間の読み・読みを読み込めなかった
  | { type: "bare-reads"; data: Float64Array }
  | { type: "bare-failed"; message: string }
  // VideoFrame を描く向きを変えた（時計回りの 90° の数。src/vision/frameTurn.ts）
  | { type: "vframe-turn"; turn: number }
  | { type: "refine-progress"; id: number; done: number; total: number }
  | { type: "refine-phase"; id: number; phase: "flush" | "decode" | "timing" }
  | { type: "refine-result"; id: number; result: RefineResult }
  // 2 回目（深い解き直し）に入る前に先に出す結果（RefineResult.quick。タイムを先に出す: src/app/timer.ts）。この後に refine-result が来る
  | { type: "refine-quick"; id: number; result: RefineResult }
  // 見えた通りの 3D 再生の材料の残り（refine-result の motionPending の後に来る。作れなければ null）
  | { type: "refine-motion"; id: number; motion: MotionTrack | null }
  | { type: "refine-error"; id: number; message: string }
  | { type: "stream-partial"; id: number; partial: StreamPartial }
  // 前向きの途中の状態（RefineInput.forwardShow のとき。回し始めてから止めるまで）
  | { type: "stream-forward"; id: number; show: ForwardShow }
  | { type: "video-info"; id: number; info: VideoFileInfo; analyzedFrames: number }
  | { type: "detected"; id: number; markers: Marker[] }
  // 待っている間に、より動きの小さいフレームを選んだので処理しなかったフレーム（送った枚数を数え直すため）
  | { type: "frame-skipped"; id: number; seq?: number }
  // 補助の Worker の認識結果
  | { type: "recognized"; id: number; seq: number; t: number; width: number; height: number; result: RecognizedFrame; procMs: number };

// ソルブ中の精密解析の途中結果（前向きに t まで解いたもの）
export interface StreamPartial {
  t: number; // 解析が進んだ時刻（ms）
  frames: number;
  behindMs: number; // 受け取った録画の最後からの遅れ
}
