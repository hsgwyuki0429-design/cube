// 指の判定（src/aruco/colorFill.ts の skinFraction）の見間違いを直した案を、本体を変えずに試す（docs/history.md の
// 「指の判定の見間違いを直すと」）。realVideo.debug.test.ts の REAL_SKIN=L30 などで、本体の skinFraction の代わりにここの判定を使う
// （vi.mock。ID なし追跡の allow と masked の両方が変わる）。REAL_CARRY=ファイルで、ID なし追跡（src/aruco/idTrack.ts）が引き継いだ ID を
// フレームごとに書き出す（tests/debug/skinCarry.debug.test.ts で正解の状態と照らす）。DOM もカメラも知らない
import { IdTracker } from "../../../src/aruco/idTrack";
import type { VisibleFace } from "../../../src/aruco/cube";
import type { ImageLike } from "../../../src/aruco/detect";
import { skinLike } from "../../../src/track/colorModel";
import { rgbToLab } from "../../../src/vision/color";
import { type Mat3, applyH } from "../../../src/vision/homography";

// 案: 肌らしい点（skinLike）のうち、Lab の明るさ L が minL より暗い点・色味（彩度）が minC より小さい点は数えない。
// 指の点は L の中央 40〜43・色味 31〜32、ID の読めた赤のマスの肌らしい点は L 26・色味 26、橙は L 23・色味 22（docs/history.md）
export type SkinRule = { minL: number; minC: number };
export const SKIN_RULES: Record<string, SkinRule> = { L30: { minL: 30, minC: 0 }, L30C20: { minL: 30, minC: 20 } };

// skinFraction と同じ点（マスの内側 8〜92% を 7×7 点）で、案の決まりで肌らしい点の割合
export function skinFractionRule(img: ImageLike, H: Mat3, cell: number, rule: SkinRule): number {
  const r = Math.floor(cell / 3);
  const c = cell % 3;
  let n = 0;
  let skin = 0;
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      const [x, y] = applyH(H, c + 0.08 + (0.84 * (j + 0.5)) / 7, r + 0.08 + (0.84 * (i + 0.5)) / 7);
      const xi = Math.round(x);
      const yi = Math.round(y);
      if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) continue;
      const k = (yi * img.width + xi) * 4;
      n++;
      const lab = rgbToLab(img.data[k], img.data[k + 1], img.data[k + 2]);
      if (skinLike(lab) && lab[0] >= rule.minL && Math.hypot(lab[1], lab[2]) >= rule.minC) skin++;
    }
  return n ? skin / n : 0;
}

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
