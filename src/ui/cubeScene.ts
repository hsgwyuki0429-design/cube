// ライブの 3D キューブの描画（three.js を直接使う。cubing.js の TwistyPlayer は使わない）。DOM は canvas だけ。
//
// 見た目は本物のスピードキューブに寄せる: 黒い本体の角の丸いキューブ 26 個に、角の丸いステッカー。少し上・右から見下ろす
// 目線（上・正面・右の 3 面が見える）で、遠近をつけて描く。
// 状態は facelet の色（src/cube/model.ts と同じ 54 枚）で持ち、ステッカーの色を塗り替えて表す。手を回すときは、その層の
// キューブを回転の軸のまわりに回して見せ、回し終えたら回転を戻して回した後の色に塗り替える（見た目は同じ）。
import {
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { NORMAL, applyMove, faceletGeometry, moveAmount, moveFace, solvedState, type CubeState } from "../cube/model";
import { turnMs } from "./turnTiming";

// 面 U R F D L B の色（明るい標準配色。スピードキューブのステッカーに近い色）
export const FACE_COLORS = ["#f4f5f0", "#e3263a", "#13b255", "#ffd42a", "#ff7a12", "#1f5fe0"];

// 見る目線: 定点のときは少し上（緯度）・少し右（経度）から（3 面が見える）。カメラの向きに合わせるときは真正面から（カメラと同じ）
const EYE_LAT = (26 * Math.PI) / 180;
const EYE_LON = (32 * Math.PI) / 180;
const EYE_DIST = 12.5;
const FOV = 26; // 縦の画角（度）
const FIT_R = 2.65; // キューブの外接球の半径（キュービー 0.985・角を丸めた 3×3 の対角の半分 ≈ 2.6 と少しの余白）

export { HALF_MS, MIN_TURN_MS, TURN_MS } from "./turnTiming";

// 回し方の動き: 最初に素早く動き、最後にすっと止まる（少しだけ行き過ぎて戻る: 本物のキューブのカチッと止まる感じ）
// 行き過ぎずに回す: 動き出しから回っているのが見えるように、等速と「なめらかに動き出して止まる」の半々
// （なめらかなだけだと、実際の速さ 0.1 秒の手は真ん中の 2〜3 フレームで回り切り、回っているように見えなかった）
export function smoothEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.5 * t + 0.5 * t * t * (3 - 2 * t);
}

export function turnEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const c = 1.15;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

interface Turn {
  move: number;
  start: number;
  dur: number;
  axis: Vector3;
  angle: number;
  smooth?: boolean;
  ease?: (u: number) => number; // 時間の割合 → 回した割合（見えた通りの 3D 再生: 層が実際に回った進み）
  with?: number; // 一緒に回す反対の面の手（中層回し: R' L を同じ向きに。src/cube/wideMoves.ts）
  u?: number; // 描いた進み（0〜1。smooth の手は 1 フレームに MAX_STEP までしか進めない）
}

// smooth（リザルト画面の実際の時刻どおり）の手は、1 フレームで進む量をこれまでにする: どの手も回っている途中が 3 フレーム以上見える
// （フレームが遅れた・前の手の遅れを取り戻している間でも、途中を飛ばして回り終えた絵にしない）
export const MAX_STEP = 0.3;

export class CubeScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(FOV, 1, 5, 40);
  private root = new Group(); // キューブ全体（傾き）
  private pivot = new Group(); // 回している層
  private cubies: { group: Group; pos: [number, number, number] }[] = [];
  private stickers: Mesh[] = []; // facelet 番号の順
  private mats: (MeshStandardMaterial | MeshBasicMaterial)[];
  private state: CubeState = solvedState();
  private turn: Turn | null = null;
  private queue: { move: number; dur: number; instant?: boolean; at?: number; smooth?: boolean; ease?: (u: number) => number; with?: number }[] = [];
  private paleMats: Record<"solved" | "rest", MeshBasicMaterial[]>; // ペアを目立たせている間の、ほかのピースの色
  private bodyMat: Record<"plain" | "pale", Material>;
  private boxes: Mesh[] = []; // PIECES と同じ順
  private mask: PieceMask | null = null;
  // 手を回し始めたとき（instant: 回さずに塗り替えた）
  onTurn: ((move: number, instant: boolean) => void) | null = null;
  private dirty = true;
  private raf = 0;
  private disposed = false;
  // 毎フレーム呼ぶ（向きの更新など）。true を返すと描き続ける
  onFrame: ((now: number, dt: number, root: Group) => boolean) | null = null;

  // flat: ステッカーを光の当たり方によらずいつも同じ色で描く（見せる動き: src/ui/SolveCube.tsx。反射で面が白く飛ぶと色が分からなかった）・
  // fit: 横・縦に収める半径（向きが決まっている見せ方では外接球より小さくでき、キューブが大きく見える）
  constructor(private opts: { flat?: boolean; fit?: number } = {}) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.canvas = this.renderer.domElement;

    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.add(new AmbientLight(0xffffff, 0.35));
    const key = new DirectionalLight(0xffffff, 1.5);
    key.position.set(3, 6, 5);
    this.scene.add(key);
    const fill = new DirectionalLight(0xffffff, 0.35);
    fill.position.set(-5, -2, 3);
    this.scene.add(fill);

    this.setEye(false);

    this.mats = FACE_COLORS.map((c) => (opts.flat ? new MeshBasicMaterial({ color: new Color(c) }) : new MeshStandardMaterial({ color: new Color(c), roughness: 0.28, metalness: 0, envMapIntensity: 0.55 })));
    // F2L のペアを目立たせる: ペアはふつうの色と黒い本体のまま、ほかは色を白っぽく・本体も明るい灰色にする（入れ終えた所は少し濃く残す）。
    // 前はほかを暗くしていて、ペアの黒い本体と暗くした色が混ざり、キューブ全体も見えにくかった
    this.paleMats = { solved: FACE_COLORS.map((c) => pale(c, 0.45)), rest: FACE_COLORS.map((c) => pale(c, 0.85)) };
    this.bodyMat = {
      plain: new MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.42, metalness: 0, envMapIntensity: 0.6 }),
      pale: new MeshBasicMaterial({ color: 0xb9b9be }),
    };
    const boxGeo = new RoundedBoxGeometry(0.985, 0.985, 0.985, 4, 0.11);
    const stickerGeo = roundedSquare(0.86, 0.14);
    this.scene.add(this.root);
    this.root.add(this.pivot);

    // 床の影（キューブの下にぼんやり。縁はぼかす）
    const shadow = new Mesh(new PlaneGeometry(5, 5), new MeshBasicMaterial({ map: softSpot(), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -2.6;
    this.scene.add(shadow);

    const byPos = new Map<string, Group>();
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          if (!x && !y && !z) continue;
          const g = new Group();
          g.position.set(x, y, z);
          const box = new Mesh(boxGeo, this.bodyMat.plain);
          this.boxes.push(box);
          g.add(box);
          this.root.add(g);
          this.cubies.push({ group: g, pos: [x, y, z] });
          byPos.set(`${x},${y},${z}`, g);
        }
    for (let i = 0; i < 54; i++) {
      const { pos, normal } = faceletGeometry(i);
      const m = new Mesh(stickerGeo, this.mats[Math.floor(i / 9)]);
      const n = new Vector3(...normal);
      m.position.copy(n.clone().multiplyScalar(0.4945));
      m.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n);
      byPos.get(pos.join(","))!.add(m);
      this.stickers.push(m);
    }
    this.raf = requestAnimationFrame(this.loop);
  }

  // 目線の角度を決める（緯度・経度、rad）
  setEyeAt(lat: number, lon: number): void {
    this.camera.position.set(EYE_DIST * Math.cos(lat) * Math.sin(lon), EYE_DIST * Math.sin(lat), EYE_DIST * Math.cos(lat) * Math.cos(lon));
    this.camera.lookAt(0, -0.12, 0);
    this.dirty = true;
  }

  // 目線: front = 真正面から（カメラに映ったのと同じ見え方）。false = 少し上・右から
  setEye(front: boolean): void {
    const lat = front ? 0 : EYE_LAT;
    const lon = front ? 0 : EYE_LON;
    this.camera.position.set(EYE_DIST * Math.cos(lat) * Math.sin(lon), EYE_DIST * Math.sin(lat), EYE_DIST * Math.cos(lat) * Math.cos(lon));
    this.camera.lookAt(0, 0, 0);
    this.dirty = true;
  }

  resize(w: number, h: number): void {
    if (w < 2 || h < 2) return;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 縦長の枠では横の画角が狭くなり、キューブの左右が切れた（リザルト画面の横持ち）。どう傾いてもキューブ（外接球 FIT_R）が横に
    // 収まるだけ縦の画角を広げる（広げすぎると小さくなるので、縦の画角 FOV の余白は使い切る）
    const fit = this.opts.fit ?? FIT_R;
    const need = (2 * Math.atan(fit / EYE_DIST / (w / h)) * 180) / Math.PI;
    this.camera.fov = Math.max(this.opts.fit ? (2 * Math.atan(fit / EYE_DIST) * 180) / Math.PI : FOV, need);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  // その場でこの状態にする（回さない）
  setState(state: ArrayLike<number>): void {
    this.cancelTurns();
    this.state = Uint8Array.from(state);
    this.paint();
  }

  getState(): CubeState {
    return this.state;
  }

  // 手を回す（前の手を回し終えてから）。dur（ms）を渡せばその長さで、なければ決まった速さ（溜まっていれば速める）。
  // at: 回し始める時刻（performance.now() の時間軸。前の手が回し終わっていればその時刻から: 実際の時刻どおりに回す）・
  // smooth: 行き過ぎて戻る動きをせずに、なめらかに動き出して止まる（実際の手の動きに合わせる）・
  // ease: smooth の手の回し方を、時間の割合 → 回した割合で決める（見えた通りの 3D 再生: 層が実際に回った進み）
  // together: 一緒に回す反対の面の手（中層回し。同じ軸を同じ向きに回す手だけ）
  enqueue(move: number, dur = 0, at?: number, smooth?: boolean, ease?: (u: number) => number, together?: number): void {
    this.queue.push({ move, dur, at, smooth, ...(ease ? { ease } : {}), ...(together !== undefined ? { with: together } : {}) });
  }

  // 時刻から決まる絵をそのまま描く（手の列を溜めない: src/ui/SolveCube.tsx）。state = この手の前の状態、turn = 回している手とその進み
  // （0〜1）。turn がなければ state のまま
  private shown: { state: ArrayLike<number> | null; move: number; with: number } = { state: null, move: -1, with: -1 };
  showTurn(state: ArrayLike<number>, turn: { move: number; with?: number; k: number } | null): void {
    const mv = turn?.move ?? -1;
    const w = turn?.with ?? -1;
    if (this.shown.state !== state || this.shown.move !== mv || this.shown.with !== w) {
      this.shown = { state, move: mv, with: w };
      this.cancelTurns();
      for (const c of this.cubies) if (c.group.parent === this.pivot) this.root.add(c.group);
      this.pivot.quaternion.identity();
      this.state = Uint8Array.from(state);
      this.paint();
      if (turn) {
        const n = NORMAL[moveFace(mv)];
        for (const c of this.cubies) {
          const d = c.pos[0] * n[0] + c.pos[1] * n[1] + c.pos[2] * n[2];
          if (d === 1 || (w >= 0 && d === -1)) this.pivot.add(c.group);
        }
      }
    }
    if (turn) {
      const amount = moveAmount(mv);
      const angle = amount === 1 ? -Math.PI / 2 : amount === 2 ? -Math.PI : Math.PI / 2;
      this.pivot.quaternion.setFromAxisAngle(new Vector3(...NORMAL[moveFace(mv)]), angle * turn.k);
    }
    this.dirty = true;
  }

  // ピースごとの見せ方（null = 全部ふつう）。ピースはステッカーの色の組で見分ける（センターは 1 色）
  setMask(mask: PieceMask | null): void {
    this.mask = mask;
    this.paint();
  }

  // 回している手があるか
  turning(): boolean {
    return !!this.turn;
  }

  // 回している手と待っている手（この順に）
  pending(): number[] {
    return [...(this.turn ? [this.turn.move] : []), ...this.queue.map((q) => q.move)];
  }

  // 待っている手の数（回している手は含まない）
  waiting(): number {
    return this.queue.length;
  }

  // 待っている手を置き換える（回している手はそのまま）。instant[i] が true の手は回さずに、順番が来たらその場で塗り替える
  setQueue(moves: number[], instant?: boolean[]): void {
    this.queue = moves.map((move, i) => ({ move, dur: 0, instant: !!instant?.[i] }));
  }

  // 回している途中の手・待っている手をやめる（回している手は回し終えたことにしない）
  cancelTurns(): void {
    this.queue = [];
    if (this.turn) this.endTurn(false);
  }

  invalidate(): void {
    this.dirty = true;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  private paint(): void {
    PIECES.forEach((ids, p) => {
      const look = this.mask?.(ids.map((i) => this.state[i])) ?? "pair";
      this.boxes[p].material = look === "pair" ? this.bodyMat.plain : this.bodyMat.pale;
      const mats = look === "pair" ? this.mats : this.paleMats[look];
      for (const i of ids) this.stickers[i].material = mats[this.state[i]];
    });
    this.dirty = true;
  }

  private startTurn(now: number): void {
    // 回さない手は、順番が来たらその場で塗り替える
    while (this.queue[0]?.instant) {
      const q = this.queue.shift()!;
      this.state = applyMove(this.state, q.move);
      this.paint();
      this.onTurn?.(q.move, true);
    }
    const next = this.queue.shift();
    if (!next) return;
    const f = moveFace(next.move);
    const amount = moveAmount(next.move);
    const n = NORMAL[f];
    // 時計回り（外から見て）= 外向きの法線のまわりに -90°
    const angle = amount === 1 ? -Math.PI / 2 : amount === 2 ? -Math.PI : Math.PI / 2;
    const dur = next.dur > 0 ? next.dur : turnMs(amount, this.queue.filter((q) => !q.instant).length);
    const both = next.with !== undefined;
    for (const c of this.cubies) {
      const d = c.pos[0] * n[0] + c.pos[1] * n[1] + c.pos[2] * n[2];
      if (d === 1 || (both && d === -1)) this.pivot.add(c.group);
    }
    this.turn = { move: next.move, start: next.at !== undefined ? Math.max(next.at, this.turnEnd) : now, dur, axis: new Vector3(...n), angle, smooth: next.smooth, ease: next.ease, ...(both ? { with: next.with } : {}) };
    this.onTurn?.(next.move, false);
  }

  private turnEnd = -Infinity; // 前の手を回し終えるはずだった時刻
  private endTurn(done: boolean): void {
    const t = this.turn!;
    this.turn = null;
    this.turnEnd = done ? t.start + t.dur : -Infinity;
    for (const c of this.cubies) if (c.group.parent === this.pivot) this.root.add(c.group);
    this.pivot.quaternion.identity();
    if (done) this.state = applyMove(this.state, t.move);
    if (done && t.with !== undefined) this.state = applyMove(this.state, t.with);
    this.paint();
  }

  // 今の手の進みを now まで進める（1 フレームに 1 回）
  private advance(now: number): number {
    const t = this.turn!;
    const raw = Math.max(0, (now - t.start) / t.dur);
    t.u = t.smooth ? Math.min(raw, (t.u ?? 0) + MAX_STEP) : raw;
    return t.u;
  }

  private last = 0;
  private loop = (now: number) => {
    if (this.disposed) return;
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    if (!this.turn && this.queue.length) this.startTurn(now);
    if (this.turn) {
      if (this.advance(now) >= 1) {
        this.endTurn(true);
        if (this.queue.length) this.startTurn(now);
        if (this.turn) this.advance(now);
      }
      if (this.turn) {
        const u = this.turn.u ?? 0;
        const k = this.turn.smooth ? (this.turn.ease ?? smoothEase)(u) : turnEase(u);
        this.pivot.quaternion.setFromAxisAngle(this.turn.axis, this.turn.angle * k);
      }
      this.dirty = true;
    }
    if (this.onFrame?.(now, dt, this.root)) this.dirty = true;
    if (this.dirty) {
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    }
    this.raf = requestAnimationFrame(this.loop);
  };
}

// ピースの見せ方: pair = 目立たせる・solved = 入れ終えた所・rest = ほか（src/cube/f2l.ts の f2lLook）
export type PieceLook = "pair" | "solved" | "rest";
export type PieceMask = (colors: number[]) => PieceLook;

// キュービーごとの facelet 番号（センター・エッジ・コーナー。x・y・z の小さい順 = CubeScene が作る順）
const PIECES: number[][] = (() => {
  const by = new Map<string, number[]>();
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) by.set(`${x},${y},${z}`, []);
  for (let i = 0; i < 54; i++) by.get(faceletGeometry(i).pos.join(","))!.push(i);
  return [...by.values()];
})();

// 白っぽくした色（k = 1 で明るい灰色。見た目の濃さどおりに sRGB で混ぜる）
function pale(color: string, k: number): MeshBasicMaterial {
  const c = new Color(color).convertLinearToSRGB().lerp(new Color("#ececee").convertLinearToSRGB(), k);
  return new MeshBasicMaterial({ color: c.convertSRGBToLinear() });
}

// 行優先 3×3 の回転行列 → 四元数
export function matToQuat(m: readonly number[]): Quaternion {
  return new Quaternion().setFromRotationMatrix(new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
}

// 真ん中が濃く、縁へ消えていく丸い影
function softSpot(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(0,0,0,0.32)");
  r.addColorStop(0.5, "rgba(0,0,0,0.14)");
  r.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function roundedSquare(size: number, r: number): ShapeGeometry {
  const h = size / 2;
  const s = new Shape();
  s.moveTo(-h + r, -h);
  s.lineTo(h - r, -h);
  s.quadraticCurveTo(h, -h, h, -h + r);
  s.lineTo(h, h - r);
  s.quadraticCurveTo(h, h, h - r, h);
  s.lineTo(-h + r, h);
  s.quadraticCurveTo(-h, h, -h, h - r);
  s.lineTo(-h, -h + r);
  s.quadraticCurveTo(-h, -h, -h + r, -h);
  return new ShapeGeometry(s, 6);
}

// 向きを時間でなめらかに追う（時定数 tauMs）
export function approach(cur: Quaternion, target: Quaternion, dtMs: number, tauMs: number): void {
  cur.slerp(target, 1 - Math.exp(-Math.max(0, dtMs) / tauMs));
}
