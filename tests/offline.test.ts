// ソルブ後の再構成（前後両方向から解き直してつなぐ）: 途中で指が大きく隠しても、始まり（スクランブル後）と
// 終わり（完成）の両側から辻褄の合う手順を選べること。前向きだけ（リアルタイムと同じ）と比べる
import { describe, expect, it } from "vitest";
import { F, R, U, applyMove, applyMoves, invertMoves, isSolved, solvedState } from "../src/cube/model";
import { MoveDecoder } from "../src/track/decoder";
import { DEFAULT_OFFLINE, OfflineForward, type OfflineStats, THIN_OFFLINE, decodeOffline, thinAt } from "../src/track/offline";
import type { Observation } from "../src/track/types";
import { ALL_MOVES, canonical, editDistance, observe, randomMove, rng } from "./sim";

function session(seed: number, moves: number, blackout: [number, number], perStep = () => 1, misread = 0.03) {
  const rnd = rng(seed);
  const truth: number[] = [];
  let prev: number | undefined;
  for (let i = 0; i < moves; i++) truth.push((prev = randomMove(rnd, prev, ALL_MOVES)));
  const start = applyMoves(solvedState(), invertMoves(truth));
  const obs: Observation[] = [];
  let state = start;
  let t = 0;
  const slots = [F, U, R];
  const clean = { misread, hidden: 0.1, mismatchCost: 1.5 };
  // 指で大きく隠れている区間: ほとんど見えず、見えても誤読が多い
  const dark = { misread: 0.2, hidden: 0.75, mismatchCost: 1.5 };
  obs.push(observe(state, 0, slots, t, t, rnd, clean));
  let i = 0;
  let step = 0;
  while (i < truth.length) {
    const k = Math.min(perStep(), truth.length - i);
    for (let j = 0; j < k; j++) state = applyMove(state, truth[i++]);
    step++;
    const tPrev = t + 40;
    t += 200;
    const noise = step >= blackout[0] && step < blackout[1] ? dark : clean;
    obs.push(observe(state, 0, slots, t, tPrev, rnd, noise));
  }
  for (let j = 0; j < 2; j++) {
    t += 200;
    obs.push(observe(state, 0, slots, t, t - 150, rnd, { misread: 0, hidden: 0, mismatchCost: 1.5 }));
  }
  return { truth, start, obs, lastT: t };
}

const acc = (decoded: number[], truth: number[]) => 1 - editDistance(canonical(decoded), canonical(truth)) / Math.max(1, truth.length);

describe("offline reconstruction (forward + backward meet)", () => {
  it("recovers moves hidden behind fingers in the middle of the solve", () => {
    let fwdSum = 0;
    let offSum = 0;
    let offEnd = 0;
    const N = 8;
    for (let seed = 1; seed <= N; seed++) {
      const s = session(seed, 30, [10, 16], () => 1 + (seed % 2));
      // リアルタイムと同じ前向きのみ（最後に完成へ合わせる）
      const fwd = new MoveDecoder(s.start, { beamWidth: 32, maxMovesPerStep: 3 });
      for (const o of s.obs) fwd.observe(o);
      const fm = fwd.finish(solvedState(), s.lastT, 2) ?? fwd.bestMoves();
      fwdSum += acc(fm.map((m) => m.move), s.truth);
      const off = decodeOffline(s.obs, s.start, solvedState(), s.lastT);
      offSum += acc(off.moves.map((m) => m.move), s.truth);
      if (off.reachedEnd && isSolved(applyMoves(s.start, off.moves.map((m) => m.move)))) offEnd++;
    }
    // 再構成は前向きのみより正確で、必ず完成にたどり着く手順を出す
    expect(offEnd).toBe(N);
    expect(offSum / N).toBeGreaterThanOrEqual(fwdSum / N);
    expect(offSum / N).toBeGreaterThan(0.9);
  }, 180000); // 8 本を解き直す（1 観測 4 手まで・候補 128 にしてから CI の実行機で 60 秒を超えた）

  it("matches the forward result when nothing is hidden", () => {
    const s = session(42, 25, [99, 99]);
    const off = decodeOffline(s.obs, s.start, solvedState(), s.lastT);
    expect(acc(off.moves.map((m) => m.move), s.truth)).toBe(1);
    expect(off.reachedEnd).toBe(true);
  });

  // 前後どちらも、まったく見えない同じ区間で見失う: 3 手 + 3 手の突き合わせでつなぐ（橋渡し）
  function hiddenStretch(seed: number, moves: number, b0: number, b1: number, perMove = 1, dark = { misread: 0, hidden: 1, mismatchCost: 1.5 }) {
    const rnd = rng(seed);
    const truth: number[] = [];
    let prev: number | undefined;
    for (let i = 0; i < moves; i++) truth.push((prev = randomMove(rnd, prev, ALL_MOVES)));
    const start = applyMoves(solvedState(), invertMoves(truth));
    const obs: Observation[] = [];
    let state = start;
    let t = 0;
    const clean = { misread: 0.03, hidden: 0.1, mismatchCost: 1.5 };
    obs.push(observe(state, 0, [F, U, R], t, t, rnd, clean));
    for (let i = 0; i < truth.length; i++) {
      state = applyMove(state, truth[i]);
      for (let j = 0; j < perMove; j++) {
        t += 200 / perMove;
        obs.push(observe(state, 0, [F, U, R], t, t - 150 / perMove, rnd, i >= b0 && i < b1 ? dark : clean));
      }
    }
    return { truth, start, obs, lastT: t };
  }

  it("bridges a stretch hidden from both directions", () => {
    for (const seed of [20, 32]) {
      const s = hiddenStretch(seed, 20, 6 + (seed % 5), 8 + (seed % 5) + (seed % 3));
      // 橋渡しを確かめるため 1 観測 3 手まで・候補 64（既定の 4 手まで・候補 128 では、この長さの隠れた区間は前後から直接つながる）
      const off = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, decoder: { ...DEFAULT_OFFLINE.decoder, beamWidth: 64, maxMovesPerStep: 3, deepHyps: Number.POSITIVE_INFINITY } });
      expect(off.method).toBe("bridge");
      expect(isSolved(applyMoves(s.start, off.moves.map((m) => m.move)))).toBe(true);
      expect(acc(off.moves.map((m) => m.move), s.truth)).toBe(1);
    }
  });

  // 精密解析は 1 回目がつながらなければ 2 回目を先にする（defer）: 後から続けた答えは、続けずに進めた答えと同じ
  it("橋渡しの前で返して（defer）後から続けても同じ答え", () => {
    const s = hiddenStretch(20, 20, 6, 10);
    const opts = { ...DEFAULT_OFFLINE, decoder: { ...DEFAULT_OFFLINE.decoder, beamWidth: 64, maxMovesPerStep: 3, deepHyps: Number.POSITIVE_INFINITY } };
    const a = decodeOffline(s.obs, s.start, solvedState(), s.lastT, opts);
    const d = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...opts, defer: true });
    expect(d.reachedEnd).toBe(false);
    expect(d.resume).toBeDefined();
    // 続ける前から、後ろ向きに追えた最後の手（タイムの終わりを先に出す: Refiner.result の onQuick）は付いている
    const tail = d.tail ?? [];
    expect(tail.length).toBeGreaterThan(0);
    const b = d.resume!();
    expect([tail[tail.length - 1].move, tail[tail.length - 1].t]).toEqual([b.moves[b.moves.length - 1].move, b.moves[b.moves.length - 1].t]);
    expect(b.method).toBe(a.method);
    expect(b.moves.map((m) => [m.move, m.t, m.inferred])).toEqual(a.moves.map((m) => [m.move, m.t, m.inferred]));
    expect(d.resume!()).toBe(b);
  });

  // 深い 2 回目の探す所の上限（searchEvals・searchDeadline）: 後ろ向きを途中でやめても、橋渡し・前向きを補う所で完成させる
  it("探す所の上限で後ろ向きをやめても、橋渡しで完成までつなぐ", () => {
    const s = hiddenStretch(20, 20, 6, 10);
    const opts = { ...DEFAULT_OFFLINE, decoder: { ...DEFAULT_OFFLINE.decoder, beamWidth: 64, maxMovesPerStep: 3, deepHyps: Number.POSITIVE_INFINITY } };
    const full: OfflineStats = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
    decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...opts, stats: full });
    const st: OfflineStats = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
    const cut = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...opts, searchEvals: (full.fwdEvals ?? 0) + Math.floor((full.backEvals ?? 0) / 2), stats: st });
    expect(st.searchCut).toBe("back");
    expect(st.backEvals ?? 0).toBeLessThan(full.backEvals ?? 0);
    expect(cut.reachedEnd).toBe(true);
    expect(cut.timedOut).toBeUndefined();
    // 前向きの途中で過ぎたら、前向きの結果（終わりに届かない）を返す
    const st2: OfflineStats = { fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: 0 };
    const early = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...opts, searchEvals: 10, stats: st2 });
    expect(st2.searchCut).toBe("fwd");
    expect(early.reachedEnd).toBe(false);
    expect(early.timedOut).toBe(true);
  });

  // 観測の多い長いソルブで長く隠れて、つなげない: 橋渡しの表を全観測ぶん持っていた間は数 GB 使って落ちた（iPhone でタブごと）。
  // いまは表を直近の分だけ持ち、時間の上限で打ち切る
  it("gives up bridging a long hidden stretch without blowing up memory", () => {
    const s = hiddenStretch(3, 40, 15, 30, 3, { misread: 0.4, hidden: 0.9, mismatchCost: 1.5 });
    const before = process.memoryUsage().heapUsed;
    let peak = 0;
    const t0 = performance.now();
    const off = decodeOffline(s.obs, s.start, solvedState(), s.lastT);
    peak = Math.max(peak, process.memoryUsage().heapUsed - before);
    // 後ろ向き 30 秒（BACKWARD_MS）+ 橋渡し 10 秒（BRIDGE_MS）の上限で打ち切る。CI の遅い実行機では上限に少し足した時間がかかる
    expect(performance.now() - t0).toBeLessThan(80000);
    expect(peak / 1e6).toBeLessThan(400);
    expect(off.moves.length).toBeGreaterThan(0);
  }, 120000);
});

describe("最後に見えなかった手を足して完成までつなぐ（finishDeep）", () => {
  it("2 手では届かなくても 3 手・4 手まで足してつなぐ", async () => {
    const { MoveDecoder } = await import("../src/track/decoder");
    const { finishDeep } = await import("../src/track/offline");
    const { applyMoves, parseMoves, solvedState, statesEqual } = await import("../src/cube/model");
    const dec = new MoveDecoder(solvedState(), {}, [0]);
    const end = applyMoves(solvedState(), parseMoves("R U F' L"));
    const moves = finishDeep(dec, end, 1000);
    expect(moves).not.toBeNull();
    expect(moves!.every((m) => m.inferred)).toBe(true);
    expect(statesEqual(applyMoves(solvedState(), moves!.map((m) => m.move)), end)).toBe(true);
  }, 120000);
});

describe("必ず結果を出す", () => {
  it("始まりの状態が違っていても（スクランブルを間違えて回した）、完成から後ろ向きにたどった手順を返す", () => {
    for (let seed = 1; seed <= 4; seed++) {
      const { truth, start, obs, lastT } = session(seed, 30, [0, 0], () => 1, 0.01);
      // 渡す始まりの状態は、本当の状態とまったく違う（別のスクランブル）
      let wrong = start;
      for (const m of [0, 4, 8, 9, 13, 17, 2, 6, 11, 15, 3, 7, 12, 16, 1]) wrong = applyMove(wrong, m);
      const r = decodeOffline(obs, wrong, solvedState(), lastT);
      expect(r.method).toBe("backward");
      expect(r.reachedEnd).toBe(true);
      expect(Array.from(r.startState!)).toEqual(Array.from(start));
      expect(isSolved(applyMoves(start, r.moves.map((m) => m.move)))).toBe(true);
      expect(acc(r.moves.map((m) => m.move), truth)).toBeGreaterThan(0.9);
    }
    // 間違えた始まりからの前向きは見失ったまま最後まで探す（1 本 3,000 万候補・手元で 1 本 5〜6 秒）。時間の上限では切らないので純粋に CPU で、
    // CI の実行機ではほかの重いファイルと並ぶと全体が 1.5 倍ほど遅くなる日があり（12/11: 37 → 56〜63 秒。どのファイルも同じ割合）、60 秒の既定を超えた
  }, 120000);

  it("どうしてもつながらないときも、後ろ向きに追えた終わりの手を返す（タイムの終わりを決められる）", () => {
    // 真ん中が長く隠れ、その間に何手も進む（橋渡しでも届かない）
    const { truth, start, obs, lastT } = session(21, 44, [10, 26], () => 2);
    const r = decodeOffline(obs, start, solvedState(), lastT, { decoder: { beamWidth: 32, maxMovesPerStep: 3, lostAfter: 1000 }, bridge: false });
    if (r.reachedEnd) return; // つながったなら確かめることはない
    expect(r.tail?.length).toBeGreaterThan(0);
    // 終わりの数手は本当の手順の終わりと同じ
    const tail = r.tail!.slice(-3).map((m) => m.move);
    expect(canonical(tail)).toEqual(canonical(truth.slice(-3)));
    expect(r.tail![r.tail!.length - 1].t).toBeGreaterThan(lastT - 1000);
  });

  // 解き直しが長くかかっても、本体の「止まった」の見張り（controller.endAnalysis の STALL_MS）に止められないよう、ときどき知らせる。
  // 録画の画質（720p・2.5Mbps）の実物のソルブで、後ろ向き + 橋渡しが知らせなしに Node で 18 秒（iPhone では見張りの 30 秒を超えた）
  it("解き直しの間、ときどき tick を呼ぶ（後ろ向き・橋渡しの間も）", () => {
    // 真ん中が長く隠れ、その間に何手も進む（後ろ向きは見失い、橋渡しも探す）
    const s = session(21, 44, [10, 26], () => 2);
    const at: number[] = [];
    decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, tick: () => at.push(performance.now()) });
    expect(at.length).toBeGreaterThan(s.obs.length / 2);
    let gap = 0;
    for (let i = 1; i < at.length; i++) gap = Math.max(gap, at[i] - at[i - 1]);
    expect(gap).toBeLessThan(2000);
  }, 60000);

  it("後ろ向きの時間の上限を超えても結果を出す（そこまでの後ろ向き・橋渡し・前向きを補う）", () => {
    const { start, obs, lastT } = session(9, 30, [12, 16]);
    const off = decodeOffline(obs, start, solvedState(), lastT, { ...DEFAULT_OFFLINE, backwardMs: 0 });
    expect(off.moves.length).toBeGreaterThan(0);
    expect(off.reachedEnd).toBe(true);
    expect(isSolved(applyMoves(start, off.moves.map((m) => m.move)))).toBe(true);
  });
});

describe("読みが薄い区間だけ候補を広げる（OfflineOptions.thin）", () => {
  const ids = (n: number): Observation["faces"][number] => ({ slot: 0, cost: new Float32Array(54), labels: new Int8Array(9), ids: Int16Array.from({ length: 9 }, (_, i) => (i < n ? i : -1)), idCost: new Float32Array(9) });
  const ob = (t: number, n: number): Observation => ({ t, tPrevEnd: t - 30, faces: [ids(n)] });
  const opts = { ...DEFAULT_OFFLINE, thin: { ...THIN_OFFLINE, maxIds: 3, gapMs: 400, holdMs: 500, beamWidth: 512, deepHyps: 64, backward: true } };
  it("薄い観測（ID が少ない・前の観測から間がある）と、その後 holdMs の間だけ広げる", () => {
    const seq = [ob(0, 9), ob(100, 9), ob(200, 2), ob(500, 9), ob(800, 9), ob(1300, 9), ob(1400, 9)];
    const w = seq.map((_, j) => thinAt(opts, seq, j).beamWidth);
    expect(w).toEqual([128, 128, 512, 512, 128, 512, 512]);
    expect(thinAt(opts, seq, 2).deepHyps).toBe(64);
    expect(thinAt(opts, seq, 1).deepHyps).toBe(16);
  });
  it("広げる観測がなければ今の解き直しと同じ答え", () => {
    const s = session(5, 30, [12, 16], () => 2);
    const a = decodeOffline(s.obs, s.start, solvedState(), s.lastT);
    const never = { ...DEFAULT_OFFLINE, thin: { ...THIN_OFFLINE, maxIds: -1, gapMs: Infinity } };
    const b = decodeOffline(s.obs, s.start, solvedState(), s.lastT, never);
    expect(b.moves.map((m) => m.move)).toEqual(a.moves.map((m) => m.move));
    expect(b.method).toBe(a.method);
  });
  it("前向きを先に進めておいても、広げ方が違えば使わずに解き直す", () => {
    const s = session(6, 20, [8, 12]);
    const pre = new OfflineForward(s.start, DEFAULT_OFFLINE);
    for (const o of s.obs) pre.feed(o);
    expect(pre.covers(s.obs.filter((o) => o.faces.length), s.start, DEFAULT_OFFLINE)).toBe(true);
    expect(pre.covers(s.obs.filter((o) => o.faces.length), s.start, opts)).toBe(false);
    // 前向きだけ広げる（backward: false）と両方広げるのも別
    const wide = new OfflineForward(s.start, opts);
    for (const o of s.obs) wide.feed(o);
    expect(wide.covers(s.obs.filter((o) => o.faces.length), s.start, opts)).toBe(true);
    expect(wide.covers(s.obs.filter((o) => o.faces.length), s.start, { ...opts, thin: { ...opts.thin, backward: false } })).toBe(false);
  });
});

describe("解き直しの打ち切り（OfflineOptions.backLostMs・bridgeMs・deadline）", () => {
  const hidden = (seed: number, b0: number, b1: number, misread: number) => {
    const rnd = rng(seed);
    const truth: number[] = [];
    let prev: number | undefined;
    for (let i = 0; i < 24; i++) truth.push((prev = randomMove(rnd, prev, ALL_MOVES)));
    const start = applyMoves(solvedState(), invertMoves(truth));
    const obs: Observation[] = [];
    let state = start;
    let t = 0;
    const clean = { misread: 0.03, hidden: 0.1, mismatchCost: 1.5 };
    obs.push(observe(state, 0, [F, U, R], t, t, rnd, clean));
    for (let i = 0; i < truth.length; i++) {
      state = applyMove(state, truth[i]);
      t += 200;
      obs.push(observe(state, 0, [F, U, R], t, t - 150, rnd, i >= b0 && i < b1 ? { misread, hidden: 0.5, mismatchCost: 1.5 } : clean));
    }
    return { start, obs, lastT: t };
  };
  const stats = (): OfflineStats => ({ fwdMs: 0, backMs: 0, bridgeMs: 0, finishMs: 0, backStop: -1 });

  // 読み違いの多い区間で後ろ向きの一番よい仮説が 600ms 合わなくても、その後つながることがある（600 では橋渡しになり推定 5 手。1000 なら同じ meet）
  it("つながる本は、見失いで後ろ向きをやめる設定（1000ms）でも同じ答え", () => {
    const s = hidden(7, 8, 14, 0.5);
    const a = decodeOffline(s.obs, s.start, solvedState(), s.lastT);
    const b = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, backLostMs: 1000, bridgeSteps: 40 });
    expect(a.method).toBe("meet");
    expect(b.method).toBe("meet");
    expect(b.moves.map((m) => m.move)).toEqual(a.moves.map((m) => m.move));
  }, 120000);

  it("つながる所がないまま後ろ向きが見失い続けたら、最初の観測まで進まずにやめて橋渡しへ", () => {
    const s = hidden(3, 10, 20, 0.4);
    const full = stats();
    const a = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, stats: full });
    const cut = stats();
    const b = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, backLostMs: 1000, stats: cut });
    expect(full.backStop).toBe(0);
    expect(cut.backLost).toBe(true);
    expect(cut.backStop).toBeGreaterThan(5);
    expect(a.method).toBe("bridge");
    expect(b.method).toBe("bridge");
    expect(b.moves.map((m) => m.move)).toEqual(a.moves.map((m) => m.move));
  }, 120000);

  it("deadline で打ち切った答えには timedOut が付く", () => {
    const s = session(42, 25, [99, 99]);
    const r = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, deadline: performance.now() - 1 });
    expect(r.timedOut).toBe(true);
  });

  // 量の上限は計算機の速さによらない: 同じ入力なら打ち切る所も答えも同じ
  it("評価した候補の数の上限（maxEvals）で打ち切る所は毎回同じ", () => {
    const s = session(42, 25, [99, 99]);
    const all = stats();
    const a = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, stats: all });
    expect(a.timedOut).toBeUndefined();
    const total = all.fwdEvals! + all.backEvals!;
    expect(total).toBeGreaterThan(0);
    // 前向きの途中で尽きる
    const half = Math.round(all.fwdEvals! / 2);
    const r1 = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, maxEvals: half });
    const r2 = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, maxEvals: half });
    expect(r1.timedOut).toBe(true);
    expect(r1.reachedEnd).toBe(false);
    expect(r2.moves.map((m) => m.move)).toEqual(r1.moves.map((m) => m.move));
    // 足りれば打ち切らずに同じ答え
    const b = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, maxEvals: total + 1 });
    expect(b.timedOut).toBeUndefined();
    expect(b.moves.map((m) => m.move)).toEqual(a.moves.map((m) => m.move));
  });

  it("橋渡しで調べる観測の数の上限（bridgeSteps）", () => {
    const s = hidden(3, 10, 20, 0.4);
    const st = stats();
    const r = decodeOffline(s.obs, s.start, solvedState(), s.lastT, { ...DEFAULT_OFFLINE, backLostMs: 1000, bridgeSteps: 0, stats: st });
    expect(r.method).not.toBe("bridge");
    expect(st.bridgeSteps ?? 0).toBe(0);
  }, 120000);
});
