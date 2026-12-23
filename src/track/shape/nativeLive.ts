// ライブも Swift の読みで回す（?nativelive=1。src/vision/vision.worker.ts の native-live）: Swift が全フレームを検出してキューブ当てはめに通した読み
// （src/track/shape/latticeWire.ts）を、撮った順に gapMs 以上あけて間引き、当てはめた面をライブの読み（FrameResult）にする。画素は読まない。
// 今のライブの追跡は 60 枚/秒前後に合わせてあり、全フレームを入れると 3D の一致が下がった（realVideo の REAL_LIVE_NATIVE）。
// 手元で同じものを通すのは realVideo の REAL_LIVE_NATIVE_GAP
// 8 本の多数決（?nativelive=team。src/track/liveTeam.ts）では all で全部のフレームを読みにし、間引きで残らない分に extra を付ける
import { shiftsOf } from "../../vision/arucoFrame";
import type { FrameResult } from "../../vision/pipeline";
import { LatticeTracker, SWIFT_LATTICE } from "./lattice";
import { LatticeReader } from "./latticeRead";
import type { LatFrame } from "./latticeWire";

export interface NativeLiveFrame {
  t: number;
  width: number;
  height: number;
  result: FrameResult;
  markers: LatFrame["markers"];
  turning: boolean; // 当てはめが層の回転を見ている
  extra?: true; // 間引きで残らないフレーム（all のときだけ）。多数決にだけ使い、画面・開始と停止の判定には渡さない
}

export class NativeLive {
  private reader: LatticeReader | null = null;
  private tracker: LatticeTracker | null = null;
  private lastT = -Infinity;
  /**
   * refit: Swift の当てはめ（全フレームで進めたもの）を使わず、間引いて残ったフレームのマーカーだけで当てはめ直す（JS。1 枚 2〜3ms）。
   * skipTurn: 当てはめが層の回転を見ているフレームは使わない（次の回っていないフレームを使う）。速い手の途中では当てはめが回っている層を
   * 取り違え（違う軸の層とみる）、そのマスを止まった位置として読むので、ライブがありもしない手を作って外れたままになった
   */
  constructor(
    readonly gapMs = 15,
    readonly refit = false,
    readonly skipTurn = true,
  ) {}
  /** 届いた読み（撮った順）のうち、間引いて残ったものを読みにする */
  read(frames: LatFrame[], all = false): NativeLiveFrame[] {
    const out: NativeLiveFrame[] = [];
    for (const f of frames) {
      const turning = !!f.out.turn;
      const extra = f.t - this.lastT < this.gapMs || (this.skipTurn && turning);
      if (extra && !all) continue;
      if (!extra) this.lastT = f.t;
      const width = Math.round(f.cam.cx * 2);
      const height = Math.round(f.cam.cy * 2);
      if (!this.reader || this.reader.cam.cx * 2 !== width || this.reader.cam.cy * 2 !== height) this.reader = new LatticeReader(width, height);
      this.reader.cam.f = f.cam.f;
      let lo = f.out;
      if (this.refit) {
        if (!this.tracker || this.tracker.cam.f !== f.cam.f || this.tracker.cam.cx !== f.cam.cx || this.tracker.cam.cy !== f.cam.cy) this.tracker = new LatticeTracker({ ...f.cam }, SWIFT_LATTICE);
        lo = this.tracker.step(f.t, f.markers, []);
      }
      const m = this.reader.use(f.t, { faces: [], quads: [] }, f.markers, lo);
      this.reader.log.length = 0; // 3D 再生の材料はライブでは使わない（溜めない）
      // マーカーの四隅も入れる: 見え方（sightFrame）がマーカーの向きをここから決める。ないと向きが全部「分からない」になり、
      // 開始の判定（startDetect）とソルブ中の状態の推定（liveState）が働かない
      const quads = f.markers.map((k) => [0, 2, 4, 6].map((i): [number, number] => [k.corners[i], k.corners[i + 1]]));
      const result: FrameResult = { ...m, quads, faces: m.faces.map((fc) => ({ ...fc, held: false, shift: shiftsOf(fc.H, fc.ids ?? [], f.markers) })) };
      out.push({ t: f.t, width, height, result, markers: f.markers, turning, ...(extra ? { extra } : {}) });
    }
    return out;
  }
}

