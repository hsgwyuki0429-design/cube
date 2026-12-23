// ライブの 3D キューブの描画（three.js を直接使う。cubing.js の TwistyPlayer は使わない）。DOM は canvas だけ。
//
// 見た目は本物のスピードキューブに寄せる: 黒い本体の角の丸いキューブ 26 個に、角の丸いステッカー。少し上・右から見下ろす
// 目線（上・正面・右の 3 面が見える）で、遠近をつけて描く。
// 状態は facelet の色（src/cube/model.ts と同じ 54 枚）で持ち、ステッカーの色を塗り替えて表す。手を回すときは、その層の
// キューブを回転の軸のまわりに回して見せ、回し終えたら回転を戻して回した後の色に塗り替える（見た目は同じ）。
// 26 個の本体と 54 枚のステッカーは、材料ごとにまとめて描く（InstancedMesh）: 1 つずつだと 1 枚に 81 回の描画の命令になり、
// iPhone が熱いときに再生が 1 秒 45 回まで落ちた（→ history の「画面のラグ」）。
import {
  AmbientLight,
  type BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  InstancedMesh,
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
// 状態の色の番号にこれを入れたステッカーは黒で描く（読めていないマス: src/ui/ReadCube.tsx）
export const UNREAD = 6;

// 見る目線: 定点のときは少し上（緯度）・少し右（経度）から（3 面が見える）。カメラの向きに合わせるときは真正面から（カメラと同じ）
const EYE_LAT = (26 * Math.PI) / 180;
const EYE_LON = (32 * Math.PI) / 180;
const EYE_DIST = 12.5;
const FOV = 26; // 縦の画角（度）
const FIT_R = 2.65; // キューブの外接球の半径（キュービー 0.985・角を丸めた 3×3 の対角の半分 ≈ 2.6 と少しの余白）

export { HALF_MS, MIN_TURN_MS, TURN_MS } from "./turnTiming";

// 回し方の動き: 最初に素早く動き、最後にすっと止まる（少しだけ行き過ぎて戻る: 本物のキューブのカチッと止まる感じ）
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
}

export class CubeScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(FOV, 1, 5, 40);
  private root = new Group(); // キューブ全体（傾き）
  private pivot = new Quaternion(); // 回している層の回転
  private inTurn: boolean[] = POS.map(() => false); // 回している層のピース
  // 本体とステッカー（光の当たる描き方・いつも同じ色の描き方）。使う分だけ count に入れる
  private bodies: { plain: InstancedMesh; pale: InstancedMesh };
  private stickers: { lit: InstancedMesh; plain: InstancedMesh };
  private placed = false; // 置き場所と色が、いまの状態・回転のとおりか
  private state: CubeState = solvedState();
  private turn: Turn | null = null;
  private queue: { move: number; dur: number; instant?: boolean }[] = [];
  private pale: Record<"solved" | "rest", Color[]> = { solved: FACE_COLORS.map(() => new Color()), rest: FACE_COLORS.map(() => new Color()) }; // ペアを目立たせている間の、ほかのピースの色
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

    // F2L のペアを目立たせる: ペアはふつうの色と黒い本体のまま、ほかは色を白っぽく・本体も明るい灰色にする（入れ終えた所は少し濃く残す）。
    // 前はほかを暗くしていて、ペアの黒い本体と暗くした色が混ざり、キューブ全体も見えにくかった
    // 地が暗いときは、白っぽい方が目立ってしまうので暗い灰色に寄せる（setDark）
    const boxGeo = new RoundedBoxGeometry(0.985, 0.985, 0.985, 4, 0.11);
    const stickerGeo = roundedSquare(0.86, 0.14);
    this.scene.add(this.root);
    const batch = (geo: BufferGeometry, mat: MeshStandardMaterial | MeshBasicMaterial, n: number) => {
      const m = new InstancedMesh(geo, mat, n);
      m.count = 0;
      m.frustumCulled = false; // 置き場所が変わるので、最初の置き場所で決めた範囲で消されないように
      this.root.add(m);
      return m;
    };
    this.bodies = {
      plain: batch(boxGeo, new MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.42, metalness: 0, envMapIntensity: 0.6 }), POS.length),
      pale: batch(boxGeo, new MeshBasicMaterial(), POS.length),
    };
    const plain = batch(stickerGeo, new MeshBasicMaterial(), 54);
    this.stickers = { plain, lit: opts.flat ? plain : batch(stickerGeo, new MeshStandardMaterial({ roughness: 0.28, metalness: 0, envMapIntensity: 0.55 }), 54) };
    // 色の置き場は最初の描画より前に作る（後から足しても、組み立て済みの描き方には入らない）
    for (const m of [this.stickers.plain, this.stickers.lit]) m.setColorAt(0, UNKNOWN);
    this.setDark(false);

    // 床の影（キューブの下にぼんやり。縁はぼかす）
    const shadow = new Mesh(new PlaneGeometry(5, 5), new MeshBasicMaterial({ map: softSpot(), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -2.6;
    this.scene.add(shadow);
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
  enqueue(move: number, dur = 0): void {
    this.queue.push({ move, dur });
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
      this.pickLayer(turn ? mv : -1, w >= 0);
      this.state = Uint8Array.from(state);
      this.paint();
    }
    if (turn) {
      const amount = moveAmount(mv);
      const angle = amount === 1 ? -Math.PI / 2 : amount === 2 ? -Math.PI : Math.PI / 2;
      this.spin(new Vector3(...NORMAL[moveFace(mv)]), angle * turn.k);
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

  // 目立たせていないピースの色を、地の明るさに合わせる
  setDark(dark: boolean): void {
    const to = dark ? "#3a3a40" : "#ececee";
    FACE_COLORS.forEach((c, i) => {
      this.pale.solved[i].copy(toward(c, to, 0.45));
      this.pale.rest[i].copy(toward(c, to, 0.85));
    });
    (this.bodies.pale.material as MeshBasicMaterial).color.set(dark ? 0x77777e : 0xb9b9be);
    this.paint();
  }

  private paint(): void {
    this.placed = false;
    this.dirty = true;
  }

  // 回す層のピースを決める（move < 0 なら回さない）。both: 向かい側の層も一緒に
  private pickLayer(move: number, both = false): void {
    const n = move < 0 ? [0, 0, 0] : NORMAL[moveFace(move)];
    this.inTurn = POS.map((p) => {
      const d = p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
      return d === 1 || (both && d === -1);
    });
    this.pivot.identity();
    this.placed = false;
  }

  private spin(axis: Vector3, angle: number): void {
    this.pivot.setFromAxisAngle(axis, angle);
    this.placed = false;
  }

  // いまの状態・見せ方・回転のとおりに、本体とステッカーを並べる
  private place(): void {
    this.placed = true;
    const { bodies, stickers } = this;
    for (const m of [bodies.plain, bodies.pale, stickers.plain, stickers.lit]) m.count = 0;
    const turn = new Matrix4().makeRotationFromQuaternion(this.pivot);
    const at = new Matrix4();
    const put = (m: InstancedMesh, place: Matrix4, turned: boolean, color?: Color) => {
      m.setMatrixAt(m.count, turned ? at.multiplyMatrices(turn, place) : place);
      if (color) m.setColorAt(m.count, color);
      m.count++;
    };
    PIECES.forEach((ids, p) => {
      const look = this.mask?.(ids.map((i) => this.state[i])) ?? "pair";
      const turned = this.inTurn[p];
      put(look === "pair" ? bodies.plain : bodies.pale, BODY_AT[p], turned);
      for (const i of ids) {
        const c = this.state[i];
        if (look !== "pair" && c < 6) put(stickers.plain, STICKER_AT[i], turned, this.pale[look][c]);
        else put(c < 6 ? stickers.lit : stickers.plain, STICKER_AT[i], turned, COLORS[c] ?? UNKNOWN);
      }
    });
    for (const m of [bodies.plain, bodies.pale, stickers.plain, stickers.lit]) {
      m.visible = m.count > 0;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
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
    this.pickLayer(next.move);
    this.turn = { move: next.move, start: now, dur, axis: new Vector3(...n), angle };
    this.onTurn?.(next.move, false);
  }

  private endTurn(done: boolean): void {
    const t = this.turn!;
    this.turn = null;
    this.pickLayer(-1);
    if (done) this.state = applyMove(this.state, t.move);
    this.paint();
  }

  private last = 0;
  private loop = (now: number) => {
    if (this.disposed) return;
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    if (!this.turn && this.queue.length) this.startTurn(now);
    if (this.turn) {
      if (now - this.turn.start >= this.turn.dur) {
        this.endTurn(true);
        if (this.queue.length) this.startTurn(now);
      }
      if (this.turn) this.spin(this.turn.axis, this.turn.angle * turnEase((now - this.turn.start) / this.turn.dur));
      this.dirty = true;
    }
    if (this.onFrame?.(now, dt, this.root)) this.dirty = true;
    if (this.dirty) {
      this.dirty = false;
      if (!this.placed) this.place();
      this.renderer.render(this.scene, this.camera);
    }
    this.raf = requestAnimationFrame(this.loop);
  };
}

// ピースの見せ方: pair = 目立たせる・solved = 入れ終えた所・rest = ほか（src/cube/f2l.ts の f2lLook）
export type PieceLook = "pair" | "solved" | "rest";
export type PieceMask = (colors: number[]) => PieceLook;

// 26 個のピースの位置（x・y・z の小さい順）
const AXIS = [-1, 0, 1];
const POS: number[][] = AXIS.flatMap((x) => AXIS.flatMap((y) => AXIS.map((z) => [x, y, z]))).filter((p) => p.some((v) => v !== 0));
// ピースごとの facelet 番号（センター・エッジ・コーナー。POS と同じ順）
const PIECES: number[][] = POS.map((p) => Array.from({ length: 54 }, (_, i) => i).filter((i) => faceletGeometry(i).pos.join() === p.join()));

// 回していないときの置き場所（本体は POS の順・ステッカーは facelet 番号の順）
const BODY_AT = POS.map(([x, y, z]) => new Matrix4().makeTranslation(x, y, z));
const STICKER_AT = Array.from({ length: 54 }, (_, i) => {
  const { pos, normal } = faceletGeometry(i);
  const n = new Vector3(...normal);
  return new Matrix4()
    .makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n))
    .setPosition(n.multiplyScalar(0.4945).add(new Vector3(...pos)));
});
const COLORS = FACE_COLORS.map((c) => new Color(c));
const UNKNOWN = new Color(0x26262a); // まだ分からないマス

// 灰色に寄せた色（k = 1 でその灰色。見た目の濃さどおりに sRGB で混ぜる）
function toward(color: string, gray: string, k: number): Color {
  return new Color(color).convertLinearToSRGB().lerp(new Color(gray).convertLinearToSRGB(), k).convertSRGBToLinear();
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
