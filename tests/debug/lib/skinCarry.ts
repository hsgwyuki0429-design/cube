// 指の判定の見間違いを直す案（src/aruco/colorFill.ts の fingerJudge。realVideo の REAL_SKIN）の効き目を測る記録（docs/history.md の
// 「指の判定の見間違いを直すと」）: realVideo.debug.test.ts の REAL_CARRY=ファイルで、ID なし追跡（src/aruco/idTrack.ts）が引き継いだ ID を
// フレームごとに書き出す（tests/debug/skinCarry.debug.test.ts で正解の状態と照らす）。DOM もカメラも知らない
import { IdTracker } from "../../../src/aruco/idTrack";
import type { VisibleFace } from "../../../src/aruco/cube";

// 引き継いだ ID の記録（1 フレーム）: tag（L = ライブ・R = 精密解析）・時刻・面ごとに、引き継ぐ前の ID（直接読めた・格子で読めた・色で補った）、
// 引き継いだマス [マス, ID, 道（0 = 色が分からず allow・1 = 色が合う）]
export interface CarryFrame {
  tag: string;
  t: number;
  faces: { slot: number; ids: number[]; carried: [number, number, number][] }[];
}

// IdTracker.update を包んで、引き継いだ ID を記録する。tag() は記録するときの名前（realVideo の idFunnel.tag）。from より前は記録しない。
// 戻り値で元に戻す
export class CarryTap {
  frames: CarryFrame[] = [];
  // ライブの読み（FrameResult）で masked のマスの数（面のあるフレームの、面のマスあたり）
  masked = { cells: 0, masked: 0, unread: 0, maskedUnread: 0 };
  constructor(
    private tag: () => string,
    private from = -Infinity,
  ) {}

  install(): () => void {
    const orig = IdTracker.prototype.update;
    const self = this;
    IdTracker.prototype.update = function (this: IdTracker, t: number, faces: VisibleFace[], turnSlot: number | null = null, allow?: (slot: number, cell: number) => boolean): Set<number> {
      const before = faces.map((f) => ({ ids: [...f.ids], colors: [...f.colors] }));
      const filled = orig.call(this, t, faces, turnSlot, allow);
      if (t >= self.from)
        self.frames.push({
          tag: self.tag(),
          t: Math.round(t * 10) / 10,
          faces: faces.map((f, i) => ({
            slot: f.slot,
            ids: before[i].ids,
            carried: [...filled].filter((k) => Math.floor(k / 9) === f.slot).map((k) => [k % 9, f.ids[k % 9], before[i].colors[k % 9] >= 0 ? 1 : 0]),
          })),
        });
      return filled;
    };
    return () => {
      IdTracker.prototype.update = orig;
    };
  }

  // ライブの 1 フレームの読み: masked のマスを数える（unread = ID のないマス）
  countMasked(t: number, faces: { ids?: number[]; masked: boolean[] }[]): void {
    if (t < this.from) return;
    for (const f of faces)
      for (let c = 0; c < 9; c++) {
        const unread = !f.ids || f.ids[c] < 0;
        this.masked.cells++;
        if (f.masked[c]) this.masked.masked++;
        if (unread) this.masked.unread++;
        if (unread && f.masked[c]) this.masked.maskedUnread++;
      }
  }
}
