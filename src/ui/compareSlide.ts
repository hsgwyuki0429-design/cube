// リザルト画面 ⇔「動画と比べる」の移り方（src/ui/ResultScreen.tsx）: 3D のはしの小さい矢印を押すか指で引くと、動画が 3D を押し出しながら出る
// （縦持ちは上から下へ・横持ちは左から右へ）。リザルトの残りの部分は 3D に押されて縮み、ブロックの帯だけが細いタイムラインの場所へ動いて残る。
// 画面は先に「比べる」の並びにしておき（リザルトの下の部分は見えない写し .rs-ghost）、1 つの進み（0 = リザルト・1 = 比べる）で全部を動かす。
// 閉じるのは同じ動きの逆
import { useLayoutEffect, useRef } from "preact/hooks";

const SLIDE_MS = 700; // 押したとき、はしからはしまで
const MIN_MS = 220; // 指を離した所からの残りが短くても、これだけはかける
const PULL_PX = 6; // これより動いたら、押したのではなく引いた
const FLICK_MS = 260; // これより短く引いて離したら、引いた距離によらずその向きへ

export const isLandscape = () => matchMedia("(orientation: landscape)").matches;
const ORIGIN = { transformOrigin: "0 0" };

interface Motion {
  put: (p: number) => void;
  size: number; // はしからはしまでの px
  end: () => void;
}

// 比べる画面が並んでいる所に、進み 0〜1 の動きを作る
function build(hero: HTMLElement): Motion | null {
  const rs = hero.parentElement!;
  const ghost = hero.closest(".sp-is-result")?.parentElement?.querySelector<HTMLElement>(":scope > .rs-ghost");
  const shell = hero.closest(".shell");
  const video = rs.querySelector(".rs-video");
  const part = rs.querySelector(":scope > .rs-right");
  const old = ghost?.querySelector(".rs-right");
  if (!ghost || !shell || !video || !part || !old) return null;
  const side = isLandscape();
  const h = hero.getBoundingClientRect();
  const v = video.getBoundingClientRect();
  const size = side ? v.width : v.height;
  const T = (n: number) => (side ? `translateX(${n}px)` : `translateY(${n}px)`);
  const S = (k: number) => (side ? `scaleX(${k})` : `scaleY(${k})`);
  const cut = (n: number) => (side ? `inset(0 0 0 ${n}px)` : `inset(${n}px 0 0 0)`);
  const anims: Animation[] = [];
  const add = (el: Element | null | undefined, frames: Keyframe[]) => {
    if (!el) return;
    const a = el.animate(frames, { duration: 1000, easing: "linear", fill: "both" });
    a.pause();
    anims.push(a);
  };
  // 測るのは全部、動きを付ける前に
  const a = old.getBoundingClientRect();
  const app = shell.getBoundingClientRect();
  const line = rs.querySelector(".rs-tl");
  const oldBar = ghost.querySelector(".rs-blocks")?.getBoundingClientRect();
  const newBar = line?.querySelector(".rs-blocks")?.getBoundingClientRect();
  const box = line?.getBoundingClientRect();
  const edge = getComputedStyle(part).borderTopColor;

  add(hero, [{ transform: T(-size) }, { transform: "none" }]);
  add(video, [
    { transform: T(-size), clipPath: cut(size) },
    { transform: "none", clipPath: cut(0) },
  ]);
  // 残りの部分: 3D に押されて縮み、細いタイムラインの場所の厚みまで
  const [start, from, to] = side ? [a.left, a.width, app.right - h.right] : [a.top, a.height, app.bottom - h.bottom];
  add(old, [
    { transform: `${T(0)} ${S(1)}`, ...ORIGIN },
    { transform: `${T((side ? h.right : h.bottom) - start)} ${S(Math.max(1, to) / Math.max(1, from))}`, ...ORIGIN },
  ]);
  add(old, [{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0, offset: 0.9 }, { opacity: 0 }]);
  // ブロックの帯は、元の場所と大きさから新しい場所へ。横持ちは、3D が来る前に先に上の帯へ上がる
  if (box && oldBar?.width && newBar?.width) {
    const kx = oldBar.width / newBar.width;
    const ky = oldBar.height / newBar.height;
    const x = oldBar.left - box.left - (newBar.left - box.left) * kx;
    const y = oldBar.top - box.top - (newBar.top - box.top) * ky;
    const was = { transform: `translate(${x}px, ${y}px) scale(${kx}, ${ky})`, ...ORIGIN };
    const now = { transform: "none", ...ORIGIN };
    add(line, side ? [was, { ...now, offset: 0.3 }, now] : [was, now]);
  }
  // 操作は、古い方が縮んで消えてから新しい方が出る（帯の上と下で場所が入れ替わるので、動かすと帯と重なる）
  for (const x of rs.querySelectorAll(".rs-cmp-ctl > *")) add(x, [{ opacity: 0 }, { opacity: 0, offset: 0.6 }, {}]);
  add(rs.querySelector(".rs-cmp-band .pl-band-row"), [{ opacity: 0 }, { opacity: 1 }]);
  add(shell.querySelector(".appnav"), [{ opacity: 1 }, { opacity: 0, offset: 0.25 }, { opacity: 0 }]);
  if (!side) add(part, [{ borderTopColor: "transparent" }, { borderTopColor: "transparent", offset: 0.9 }, { borderTopColor: edge }]);
  document.documentElement.classList.add("rs-sliding");
  return {
    size,
    put: (p) => {
      for (const x of anims) x.currentTime = p * 1000;
    },
    end: () => {
      for (const x of anims) x.cancel();
      document.documentElement.classList.remove("rs-sliding");
    },
  };
}

interface SlideOptions {
  on: boolean; // 比べる画面か
  setOn: (on: boolean) => void;
  hero: { current: HTMLElement | null };
  before: (open: boolean) => void; // 動き出す前（再生を止める）
  opened: () => void; // 開き終わった
}

export function useCompareSlide(o: SlideOptions) {
  const opt = useRef(o);
  opt.current = o;
  const motion = useRef<Motion | null>(null);
  const at = useRef(0); // 進み
  const raf = useRef(0);
  const ended = useRef<Motion | null>(null); // 閉じ終わった動き。並びが戻った後に外す
  const pull = useRef<{ id: number; from: number; t: number; open: boolean; moved: boolean } | null>(null);
  const pulled = useRef(false); // 引いた後の click は押したことにしない

  const put = (p: number) => {
    at.current = Math.min(1, Math.max(0, p));
    motion.current?.put(at.current);
  };
  const finish = (to: 0 | 1) => {
    const m = motion.current;
    motion.current = null;
    if (to) {
      m?.end();
      opt.current.opened();
    } else {
      ended.current = m;
      opt.current.setOn(false);
    }
  };
  const glide = (to: 0 | 1) => {
    const from = at.current;
    const d = Math.abs(to - from);
    if (!motion.current || !d || matchMedia("(prefers-reduced-motion: reduce)").matches) return finish(to);
    const ms = Math.max(MIN_MS, SLIDE_MS * d);
    const t0 = performance.now();
    // 止まっている所からはゆっくり動き出し、指を離した所からは勢いのまま
    const ease = d === 1 ? (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2) : (k: number) => 1 - (1 - k) ** 3;
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      put(from + (to - from) * ease(k));
      if (k < 1) raf.current = requestAnimationFrame(tick);
      else finish(to);
    };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(tick);
  };

  const begin = (open: boolean) => {
    opt.current.before(open);
    if (open) opt.current.setOn(true); // 並びが変わったら、下の useLayoutEffect で動きを作る
    else {
      motion.current = build(opt.current.hero.current!);
      put(1);
    }
  };
  useLayoutEffect(() => {
    ended.current?.end();
    ended.current = null;
    if (!o.on) return;
    motion.current = build(opt.current.hero.current!);
    put(0);
    if (!pull.current) glide(1);
  }, [o.on]);
  useLayoutEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      motion.current?.end();
      ended.current?.end();
    },
    [],
  );

  const go = (open: boolean) => {
    if (motion.current || open === opt.current.on) return;
    begin(open);
    if (!open) glide(0);
  };
  const along = (e: PointerEvent) => (isLandscape() ? e.clientX : e.clientY);
  const release = (e: PointerEvent) => {
    const g = pull.current;
    if (!g || g.id !== e.pointerId) return;
    pull.current = null;
    if (!g.moved) return;
    pulled.current = true;
    setTimeout(() => (pulled.current = false), 50);
    if (!motion.current) return; // まだ並びが変わっていない（変わったら自分で開く）
    const flick = performance.now() - g.t < FLICK_MS && (g.open ? at.current < 1 : at.current > 0);
    glide((flick ? !g.open : at.current > 0.5) ? 1 : 0);
  };
  return {
    go,
    moving: () => motion.current !== null,
    grip: {
      onPointerDown: (e: PointerEvent) => {
        if (motion.current || pull.current) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        pull.current = { id: e.pointerId, from: along(e), t: performance.now(), open: opt.current.on, moved: false };
      },
      onPointerMove: (e: PointerEvent) => {
        const g = pull.current;
        if (!g || g.id !== e.pointerId) return;
        const d = along(e) - g.from;
        if (!g.moved) {
          if (Math.abs(d) < PULL_PX) return;
          g.moved = true;
          begin(!g.open);
        }
        if (motion.current) put((g.open ? 1 : 0) + d / motion.current.size);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onClick: () => {
        if (!pulled.current) go(!opt.current.on);
      },
    },
  };
}
