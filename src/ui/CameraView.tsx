// カメラ映像と、検出結果のオーバーレイ（スキャン中の隠れたセル。読み取りの図 = 面の格子・マス・面の札は ?debug か設定の「読み取りを表示」の
// ときだけ。マーカーの四隅・処理時間の文字は ?debug のときだけ）。読み取りの図は今の方式に合わせる: マスはマーカーの ID を直接読めたら
// その ID のステッカーの色（揃った状態の facelet → その面の表示色）、ID はあるが直接は読んでいない（前のフレームから引き継いだなど）なら
// 薄い印、ID がなければ「読めない」の印。そのフレームで 1 マスも直接読めなかった面（ライブが最近見えていた面の格子で追っているだけ）は描かない。
// 色の分類では塗らない（ライブは色で補わない）。止めた後にライブが休んでいる間は描かない
import { useEffect, useRef } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { useStore } from "../app/store";
import { ARUCO_NAMES } from "../aruco/palette";
import { displayColors } from "../app/controller";
import { type Mat3, type Pt, applyH } from "../vision/homography";
import { slotPoint } from "../vision/layout";
import type { FrameMessage } from "../vision/protocol";
import { polygonPath } from "./canvas";
import { SLOT_LABEL } from "./notation";
import { cellH, type FaceLayer } from "../aruco/cube";
import { cellReads } from "./readings";
import { CropFollower, panFor } from "./cubeCrop";

// 面の格子のまとまり: ふだんは 3×3 の 1 つ。回している途中の層があれば、本体（残りの 2 列）と層（外側の 1 列）
function blocksOf(face: { H: Mat3; layer?: FaceLayer }): { H: Mat3; rect: [number, number, number, number]; layer: boolean }[] {
  const L = face.layer;
  if (!L) return [{ H: face.H, rect: [0, 0, 3, 3], layer: false }];
  const [x0, y0, x1] = L.rect;
  const body: [number, number, number, number] = x1 - x0 === 1 ? (x0 === 0 ? [1, 0, 3, 3] : [0, 0, 2, 3]) : y0 === 0 ? [0, 1, 3, 3] : [0, 0, 3, 2];
  return [
    { H: face.H, rect: body, layer: false },
    { H: L.H, rect: L.rect, layer: true },
  ];
}

const STICKER_DISPLAY = displayColors(ARUCO_NAMES);
const STALE_MS = 400; // これだけ結果が届かなければ図を消す
// その ID のステッカーの色（ID = 揃った状態の facelet 番号 → その面の表示色）
const stickerColor = (id: number, display: string[] | null) => (display ?? STICKER_DISPLAY)[Math.floor(id / 9)] ?? "#888";

// 画面いっぱいに広げたときに映す範囲の下限（映像の縦・横の割合）。1 = 映像を全部映す（余白は映像の縁を伸ばしてぼかした絵で埋める:
// drawBackdrop）。以前は 0.62 で画面いっぱいに広げていたが、カメラに映せる範囲が狭く感じた
const COVER_MIN = 1;

// 余白に伸ばす映像の縁の幅（画面の画素）
const EDGE_PX = 10;
// 余白の絵を描くキャンバスの長辺（ぼかすので粗くてよい）
const BACKDROP_LONG = 192;

// 余白の絵: 映像を真ん中に置き、外側の EDGE_PX の帯を上下左右（角は角の小さな四角）へ伸ばして余白を埋める。ぼかしは CSS
function drawBackdrop(c: HTMLCanvasElement, video: HTMLVideoElement, W: number, H: number) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !W || !H) return;
  const k = BACKDROP_LONG / Math.max(W, H);
  const cw = Math.max(1, Math.round(W * k));
  const ch = Math.max(1, Math.round(H * k));
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  const ctx = c.getContext("2d");
  if (!ctx) return;
  const { s } = zoomOf(W, H, vw, vh);
  const rw = vw * s * k;
  const rh = vh * s * k;
  const ox = (cw - rw) / 2;
  const oy = (ch - rh) / 2;
  const e = Math.max(1, Math.min(vw / 4, vh / 4, EDGE_PX / s));
  const d = (sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => {
    if (dw > 0 && dh > 0) ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
  };
  const right = ox + rw;
  const bottom = oy + rh;
  d(0, 0, vw, vh, ox, oy, rw, rh);
  d(0, 0, vw, e, ox, 0, rw, oy + 1);
  d(0, vh - e, vw, e, ox, bottom - 1, rw, ch - bottom + 1);
  d(0, 0, e, vh, 0, oy, ox + 1, rh);
  d(vw - e, 0, e, vh, right - 1, oy, cw - right + 1, rh);
  d(0, 0, e, e, 0, 0, ox + 1, oy + 1);
  d(vw - e, 0, e, e, right - 1, 0, cw - right + 1, oy + 1);
  d(0, vh - e, e, e, 0, bottom - 1, ox + 1, ch - bottom + 1);
  d(vw - e, vh - e, e, e, right - 1, bottom - 1, cw - right + 1, ch - bottom + 1);
}

// 映像を画面いっぱいに広げる倍率（object-fit: contain からの倍率）。縦・横とも映像の COVER_MIN 以上は映す
function zoomOf(W: number, H: number, vw: number, vh: number): { s: number; zoom: number } {
  const contain = Math.min(W / vw, H / vh);
  const s = Math.min(Math.max(W / vw, H / vh), contain / COVER_MIN);
  return { s, zoom: s / contain };
}

// crop: 拡大せずに、映像のはみ出した向きだけキューブに合わせてずらす（プレイ画面の 2 分割の正方形の枠: src/ui/cubeCrop.ts の panFor）。読み取りの図も同じだけずらす
export function CameraView({ crop = false }: { crop?: boolean } = {}) {
  const app = useStore(controller.store, (s) => ({ camera: s.camera, error: s.cameraError, demo: s.demo, scanning: !!s.scan && !s.scan.result, vision: s.vision }));
  const mirrored = useStore(controller.store, (s) => s.mirror);
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const backdrop = useRef<HTMLCanvasElement>(null);
  const hint = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const follower = useRef(new CropFollower());
  // 映像が枠から片側にはみ出している幅（画面の画素。ずらせる量の上限）
  const spill = useRef<[number, number]>([0, 0]);
  const cropOn = useRef(crop);
  cropOn.current = crop;

  useEffect(() => {
    const video = controller.camera.video;
    video.className = "";
    // 余白の絵の上に重ねる
    if (backdrop.current) backdrop.current.after(video);
    else host.current?.prepend(video);
    return () => video.remove();
  }, []);

  useEffect(() => {
    controller.camera.video.classList.toggle("mirror", mirrored && !app.demo);
    backdrop.current?.classList.toggle("mirror", mirrored && !app.demo);
  }, [mirrored, app.demo]);

  // 余白の絵（映像の縁を伸ばしてぼかしたもの）。1 秒 15 枚ほどで描き直す（粗い絵なので軽い）
  useEffect(() => {
    const video = controller.camera.video;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 66 || document.hidden) return;
      last = now;
      const c = backdrop.current;
      const el = host.current;
      if (!c || !el || video.readyState < 2) return;
      try {
        drawBackdrop(c, video, el.clientWidth, el.clientHeight);
      } catch {
        /* 映像がまだ描けない */
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 切り抜き: なめらかに追い、映像・余白の絵・読み取りの図をまとめて拡大してずらす
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let applied = "";
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(100, now - last);
      last = now;
      const el = host.current;
      const v = view.current;
      if (!el || !v) return;
      if (!cropOn.current) follower.current.reset();
      else follower.current.step(now, dt, el.clientWidth, el.clientHeight, spill.current[0], spill.current[1]);
      const c = follower.current.shown;
      const t = c.k === 1 && !c.tx && !c.ty ? "" : `translate(${c.tx.toFixed(1)}px, ${c.ty.toFixed(1)}px) scale(${c.k.toFixed(4)})`;
      if (t !== applied) {
        v.style.transform = t;
        applied = t;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 映像の倍率は、フレームの結果が届かなくても、画面や映像の大きさが変わったら測り直す。iPhone でアプリを閉じずに戻ると、
  // 戻る途中の（小さい）大きさで測った倍率のまま、映像が止まって結果が届かず、カメラの画面が狭いまま残っていた。
  // 戻ったときに映像が止まっていれば再生し直す
  useEffect(() => {
    const video = controller.camera.video;
    const refit = () => {
      const el = host.current;
      if (!el || !video.videoWidth || !video.videoHeight || !el.clientWidth || !el.clientHeight) return;
      const zoom = zoomOf(el.clientWidth, el.clientHeight, video.videoWidth, video.videoHeight).zoom.toFixed(3);
      if (el.style.getPropertyValue("--zoom") !== zoom) el.style.setProperty("--zoom", zoom);
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (video.srcObject && video.paused) video.play().catch(() => undefined);
      refit();
      for (const ms of [150, 500, 1200]) setTimeout(refit, ms);
    };
    const ro = new ResizeObserver(refit);
    if (host.current) ro.observe(host.current);
    video.addEventListener("resize", refit);
    video.addEventListener("loadedmetadata", refit);
    window.addEventListener("resize", refit);
    window.addEventListener("pageshow", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ro.disconnect();
      video.removeEventListener("resize", refit);
      video.removeEventListener("loadedmetadata", refit);
      window.removeEventListener("resize", refit);
      window.removeEventListener("pageshow", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    // 結果が届かなくなったら（止めた後の休み・カメラが止まった）古い図を消す
    let stale = 0;
    const clear = () => {
      const c = canvas.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    };
    controller.liveRest.onChange = (resting) => {
      if (resting) clear();
    };
    const draw = (m: FrameMessage) => {
      clearTimeout(stale);
      stale = window.setTimeout(clear, STALE_MS);
      const c = canvas.current;
      const video = controller.camera.video;
      if (!c || !video.videoWidth) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const el = host.current;
      if (!el) return;
      const W = el.clientWidth;
      const H = el.clientHeight;
      // 映像の表示: 画面いっぱいに広げる（はみ出す分を切る）。ただし縦・横とも映像の COVER_MIN 以上は映す（縦持ちのスマホに
      // 横長の映像のとき、画面いっぱいではキューブが画面の外に出る）。video は CSS の --zoom で同じだけ拡大し、重ねる絵も合わせる
      const { s, zoom: z } = zoomOf(W, H, m.width, m.height);
      const zoom = z.toFixed(3);
      if (el.style.getPropertyValue("--zoom") !== zoom) el.style.setProperty("--zoom", zoom);
      const ox = (W - m.width * s) / 2;
      const oy = (H - m.height * s) / 2;
      spill.current = [Math.max(0, -ox), Math.max(0, -oy)];
      // ずらして映すときは、読み取りの図の canvas を映像のはみ出した分まで広げる（ずらした先にも図がある）
      const [ex, ey] = cropOn.current ? spill.current.map((v) => Math.round(v)) : [0, 0];
      const sx = `${ex}px`;
      const sy = `${ey}px`;
      if (el.style.getPropertyValue("--spill-x") !== sx) el.style.setProperty("--spill-x", sx);
      if (el.style.getPropertyValue("--spill-y") !== sy) el.style.setProperty("--spill-y", sy);
      const cw = Math.round((W + 2 * ex) * dpr);
      const ch = Math.round((H + 2 * ey) * dpr);
      if (c.width !== cw || c.height !== ch) {
        c.width = cw;
        c.height = ch;
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, ex * dpr, ey * dpr);
      ctx.clearRect(-ex, -ey, W + 2 * ex, H + 2 * ey);
      const mirror = controller.store.get().mirror && !controller.store.get().demo;
      const map = ([x, y]: Pt): Pt => [mirror ? ox + (m.width - x) * s : ox + x * s, oy + y * s];
      if (cropOn.current) {
        const outline: Pt[] = [];
        for (const f of m.faces) for (const [x, y] of [[0, 0], [3, 0], [3, 3], [0, 3]]) outline.push(map(applyH(f.H, x, y)));
        follower.current.see(panFor(outline, W, H, spill.current[0], spill.current[1]), performance.now());
      }
      const st = controller.store.get();
      const display = st.cube?.display ?? null;
      const debug = settingsStore.get().debug;
      // 読み取りの図: ?debug か設定の「読み取りを表示」。止めた後にライブが休んでいる間は描かない
      const readings = (debug || settingsStore.get().showReadings) && !controller.liveRest.resting;

      if (debug) {
        ctx.strokeStyle = "rgba(255,0,255,0.7)";
        ctx.lineWidth = 1;
        for (const q of m.quads) {
          polygonPath(ctx, q.map(map));
          ctx.stroke();
        }
      }

      for (const face of m.faces) {
        const anchor = face.slot === 2;
        const reads = cellReads(face);
        const direct = reads.filter((r) => r === "direct").length;
        // 1 マスも直接読めなかった面は描かない（最近見えていた面の格子で追っているだけで、もう見えていないことがある）
        const show = readings && direct > 0;
        // 枠と格子: 回している途中の層（外側の 1 列）があれば、本体（残りの 2 列）と層を別々の格子で描く
        const blocks = show ? blocksOf(face) : [];
        for (const bl of blocks) {
          const [x0, y0, x1, y1] = bl.rect;
          const at = (x: number, y: number) => map(applyH(bl.H, x, y));
          ctx.lineWidth = anchor ? 3 : 2;
          ctx.strokeStyle = bl.layer ? "rgba(255,176,32,0.95)" : anchor ? "rgba(111,211,255,0.95)" : "rgba(111,211,255,0.6)";
          polygonPath(ctx, [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)]);
          ctx.stroke();
          ctx.lineWidth = 1;
          ctx.strokeStyle = bl.layer ? "rgba(255,176,32,0.5)" : "rgba(111,211,255,0.45)";
          ctx.beginPath();
          for (let x = x0 + 1; x < x1; x++) {
            ctx.moveTo(...at(x, y0));
            ctx.lineTo(...at(x, y1));
          }
          for (let y = y0 + 1; y < y1; y++) {
            ctx.moveTo(...at(x0, y));
            ctx.lineTo(...at(x1, y));
          }
          ctx.stroke();
        }
        // マス（小さな四角。層のマスは層の格子で置く）: 直接読めた = その ID のステッカーの色・直接は読んでいない ID = 薄い印・ID なし = 読めない
        for (let cell = 0; cell < (show ? 9 : 0); cell++) {
          const x = (cell % 3) + 0.5;
          const y = Math.floor(cell / 3) + 0.5;
          const Hc = cellH(face, cell);
          const pts = ([[x - 0.17, y - 0.17], [x + 0.17, y - 0.17], [x + 0.17, y + 0.17], [x - 0.17, y + 0.17]] as Pt[]).map(([u, v]) => map(applyH(Hc, u, v)));
          polygonPath(ctx, pts);
          const read = reads[cell];
          if (read === "direct") {
            ctx.fillStyle = stickerColor(face.ids![cell], display);
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = "rgba(0,0,0,0.75)";
            ctx.stroke();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = "rgba(255,255,255,0.95)";
            ctx.stroke();
            ctx.lineWidth = 1;
          } else if (read === "kept") {
            // 薄い印: その ID の色を薄く・細い点線の枠
            ctx.globalAlpha = 0.35;
            ctx.fillStyle = stickerColor(face.ids![cell], display);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.setLineDash([3, 3]);
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = "rgba(255,255,255,0.7)";
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineWidth = 1;
          } else {
            ctx.strokeStyle = "rgba(255,84,104,0.9)";
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(...pts[0]);
            ctx.lineTo(...pts[2]);
            ctx.moveTo(...pts[1]);
            ctx.lineTo(...pts[3]);
            ctx.stroke();
            ctx.lineWidth = 1;
          }
        }
        // スキャン中: まだ読みがそろっていないマス（指で隠れているなど）を点線で示す
        const covered = st.scan && !st.scan.result && anchor ? st.scan.covered : undefined;
        if (covered && st.scan!.progress > 0.05) {
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = "rgba(255,176,32,0.95)";
          ctx.lineWidth = 2.5;
          for (let cell = 0; cell < 9; cell++) {
            if (covered[cell]) continue;
            const x = (cell % 3) + 0.5;
            const y = Math.floor(cell / 3) + 0.5;
            const pts = [slotPoint(face, x - 0.42, y - 0.42), slotPoint(face, x + 0.42, y - 0.42), slotPoint(face, x + 0.42, y + 0.42), slotPoint(face, x - 0.42, y + 0.42)].map(map);
            polygonPath(ctx, pts);
            ctx.stroke();
          }
          ctx.setLineDash([]);
          ctx.lineWidth = 1;
        }
        // 面の札（正面は下に: 上面と重ならないように）: 直接読めたマス / 9
        if (!show) continue;
        const label = map(slotPoint(face, 1.5, anchor ? 3.3 : -0.3));
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = "rgba(10,12,18,0.7)";
        const text = `${SLOT_LABEL[face.slot]} ${direct}/9`;
        const tw = ctx.measureText(text).width + 12;
        ctx.fillRect(label[0] - tw / 2, label[1] - 10, tw, 18);
        ctx.fillStyle = "#fff";
        ctx.fillText(text, label[0], label[1] + 3);
      }

      if (debug) {
        ctx.font = "12px ui-monospace, monospace";
        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(10,12,18,0.7)";
        ctx.fillRect(8, H - 26, 300, 20);
        ctx.fillStyle = "#9f9";
        ctx.fillText(`${m.width}x${m.height} 処理 ${m.procMs.toFixed(1)}ms 候補 ${m.quads.length} 面 ${m.faces.length}`, 14, H - 12);
      }

      if (hint.current) {
        const scanning = !!st.scan && !st.scan.result;
        let text = "";
        if (scanning) {
          const reason = st.scan?.reason;
          const hidden = st.scan?.covered ? st.scan.covered.filter((c) => !c).length : 0;
          text =
            reason === "duplicate"
              ? "その面はスキャン済みです。次の面を見せてください"
              : reason === "no-face"
                ? "面が見つかりません。キューブを枠いっぱいに近づけてください"
                : hidden && (st.scan?.progress ?? 0) > 0.5
                  ? `点線のマス（${hidden}）が読めていません。指をずらしてください`
                  : "そのまま動かさないでください…";
        }
        // スキャン以外では案内を出さない（「キューブが見えていません」を画面の真ん中に出していたのは 2026-11 にやめた）
        hint.current.textContent = text;
        hint.current.style.display = text ? "" : "none";
      }
    };
    const off = controller.onFrameResult(draw);
    return () => {
      off();
      clearTimeout(stale);
      controller.liveRest.onChange = null;
    };
  }, []);

  return (
    <div class="camera" ref={host}>
      <div class="cam-view" ref={view}>
        <canvas class="backdrop" ref={backdrop} aria-hidden="true" />
        <canvas ref={canvas} />
      </div>
      <div class="hint" ref={hint} style={{ display: "none" }} />
      {app.camera !== "on" && (
        <div class="placeholder">
          <div>
            {app.camera === "error" && <p>{app.error}</p>}
            <button class="btn primary" onClick={() => controller.startCamera()} disabled={app.camera === "starting"}>
              {app.camera === "starting" ? "起動中…" : "カメラを開始"}
            </button>
          </div>
        </div>
      )}
      {app.camera === "on" && app.vision === "loading" && (
        <div class="hint" style={{ top: 12, bottom: "auto" }}>
          画像認識エンジンを読み込み中…
        </div>
      )}
    </div>
  );
}
