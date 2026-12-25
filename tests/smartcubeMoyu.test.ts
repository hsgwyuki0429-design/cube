// スマートキューブ（MoYu）の暗号・パケットの読み方・手の並べ方・時計合わせ・つなぐ流れ（src/smartcube）。実機はまだないので、
// 暗号は Node の crypto と btcube-web（MIT。aes-js で作った値）、ビットの並びは csTimer（moyu32cube.js）の位置で組み立てたパケットで確かめる
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MOVE_NAMES, applyMoves, parseMoves, solvedState, statesEqual } from "../src/cube/model";
import { decryptBlock, encryptBlock, expandKey } from "../src/smartcube/aes";
import { IV_BASE, KEY_BASE, Op, command, cubiesToFacelets, macCandidates, macFromManufacturer, moyuCipher, parsePacket, probePacket } from "../src/smartcube/moyu";
import { type SmartCubeLog, decodeLog, fitClock, fromHex, moveTimes, toHex } from "../src/smartcube/record";
import { type BleLink, MoyuSession } from "../src/smartcube/session";
import { CenterFrame, StepTracker } from "../src/smartcube/tracker";

class BitWriter {
  bits: number[] = [];
  write(n: number, v: number): this {
    for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(v / 2 ** i) % 2);
    return this;
  }
  bytes(len = 20): Uint8Array {
    const out = new Uint8Array(len);
    this.bits.forEach((b, i) => (out[i >> 3] |= b << (7 - (i & 7))));
    return out;
  }
}

const SOLVED = "UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB";
const V5_FACE = "FBUDLR"; // 版 5 の手と色の文字の順

// 版 5（csTimer の位置）: 8..88 に 5 つの間隔（16 ビット）、88 に通し番号、96 から 5 つの手（5 ビット: 面 × 2 + 逆回り）
function v5Move(step: number, newestFirst: string[], durations: number[]): Uint8Array {
  const w = new BitWriter().write(8, Op.Move);
  for (let i = 0; i < 5; i++) w.write(16, durations[i] ?? 0);
  w.write(8, step);
  for (let i = 0; i < 5; i++) {
    const m = newestFirst[i] ?? "F";
    w.write(5, V5_FACE.indexOf(m[0]) * 2 + (m.endsWith("'") ? 1 : 0));
  }
  return w.bytes();
}
// 版 5 の状態: 面ごと（FBUDLR の順）に 8 マス × 3 ビット（センターを除く）、152 に通し番号
function v5Status(facelets: string, step: number): Uint8Array {
  const w = new BitWriter().write(8, Op.Status);
  const faceOf = (f: string) => "URFDLB".indexOf(f);
  for (const f of V5_FACE) {
    const cells = facelets.slice(faceOf(f) * 9, faceOf(f) * 9 + 9);
    for (let i = 0; i < 9; i++) if (i !== 4) w.write(3, V5_FACE.indexOf(cells[i]));
  }
  w.write(8, step);
  return w.bytes();
}
function v5Info(name: string): Uint8Array {
  const w = new BitWriter().write(8, Op.Info);
  for (let i = 0; i < 8; i++) w.write(8, name.charCodeAt(i) || 0);
  w.write(8, 1).write(8, 2).write(8, 3).write(8, 4);
  return w.bytes();
}

describe("AES と暗号", () => {
  it("AES-128 の 1 ブロックが Node の aes-128-ecb と同じ", () => {
    for (let i = 0; i < 50; i++) {
      const k = randomBytes(16);
      const p = randomBytes(16);
      const c = createCipheriv("aes-128-ecb", k, null).setAutoPadding(false).update(p);
      const w = expandKey(new Uint8Array(k));
      expect(Buffer.from(encryptBlock(w, new Uint8Array(p)))).toEqual(c);
      expect(Buffer.from(decryptBlock(w, new Uint8Array(c)))).toEqual(p);
    }
  });

  it("基の鍵・IV は csTimer の KEYS（LZString）を開いた値と同じ", () => {
    expect([...KEY_BASE]).toEqual([21, 119, 58, 92, 103, 14, 45, 31, 23, 103, 42, 19, 155, 103, 82, 87]);
    expect([...IV_BASE]).toEqual([17, 35, 38, 37, 134, 42, 44, 59, 85, 6, 127, 49, 126, 103, 33, 87]);
  });

  it("20 バイトのパケットの暗号が btcube-web の PacketCipher と同じ・戻せる", () => {
    const raw = fromHex("a530557a9fc4e90e33587da2c7ec11365b80a5ca");
    const cases: [string, string][] = [
      ["CF:30:16:00:AB:CD", "0879fb05ada86fb9e5c21e22909d7c838a8e5c38"],
      ["CF:30:16:02:12:34", "ab30e63b93e97ded8dcb30f3e4fe23c63bce754c"],
    ];
    for (const [mac, enc] of cases) {
      const c = moyuCipher(mac);
      expect(toHex(c.encrypt(raw))).toBe(enc);
      expect(toHex(c.decrypt(fromHex(enc)))).toBe(toHex(raw));
    }
  });

  it("MAC の候補: 広告・名前の末尾（MY33 は 02 から）", () => {
    expect(macCandidates("WCU_MY32_ABCD")).toEqual(["CF:30:16:01:AB:CD", "CF:30:16:00:AB:CD", "CF:30:16:02:AB:CD"]);
    expect(macCandidates("WCU_MY33_1234")[0]).toBe("CF:30:16:02:12:34");
    // 会社の番号 2 バイト + 中身（末尾 6 バイトが逆順の MAC）
    const adv = Uint8Array.from([0x00, 0x00, 0x01, 0x02, 0x03, 0xcd, 0xab, 0x00, 0x16, 0x30, 0xcf]);
    expect(macFromManufacturer(adv)).toContain("CF:30:16:00:AB:CD");
    expect(macCandidates("WCU_MY32_ABCD", macFromManufacturer(adv))[0]).toBe("CF:30:16:00:AB:CD");
  });

  it("害のない問い合わせ: 合う鍵では名前の問い合わせ、ほかの候補の鍵では命令の範囲の外", () => {
    const keys = macCandidates("WCU_MY32_DCE1").map(moyuCipher);
    for (const k of keys) {
      const enc = probePacket(k, keys, Op.Info);
      expect(k.decrypt(enc)[0]).toBe(Op.Info);
      for (const o of keys) if (o !== k) expect(o.decrypt(enc)[0]).toBeLessThan(0x80);
    }
  });
});

describe("パケットの読み方", () => {
  it("版 5 の手: csTimer の位置どおり", () => {
    const p = parsePacket(v5Move(200, ["R", "U'", "F", "B'", "L"], [10, 20, 30, 40, 50]), 5);
    expect(p.step).toBe(200);
    expect(p.moves).toEqual(["R", "U'", "F", "B'", "L"]);
    expect(p.durations).toEqual([10, 20, 30, 40, 50]);
  });

  it("版 5 の状態: 揃い・崩した状態が URFDLB の 54 文字で戻る", () => {
    expect(parsePacket(v5Status(SOLVED, 7), 5)).toMatchObject({ facelets: SOLVED, step: 7 });
    const s = applyMoves(solvedState(), "R U F' L2 D B");
    const text = Array.from(s, (c) => "URFDLB"[c]).join("");
    expect(parsePacket(v5Status(text, 9), 5).facelets).toBe(text);
  });

  it("版 4 の状態（ピース）: 揃い", () => {
    expect(cubiesToFacelets([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], Array(12).fill(0))).toBe(SOLVED);
  });

  it("名前・電池。知らない種類・ありえない値は例外（鍵が違うのを見分ける）", () => {
    expect(parsePacket(v5Info("WCU_MY32"), 5)).toMatchObject({ name: "WCU_MY32", hardware: "1.2", firmware: "3.4" });
    expect(parsePacket(command(Op.Power, 87, 1), 5)).toMatchObject({ battery: 87, charging: true });
    expect(() => parsePacket(command(0x13), 5)).toThrow();
    expect(() => parsePacket(command(Op.Power, 200), 5)).toThrow();
  });
});

describe("手の並べ方", () => {
  it("通し番号の差だけ出す・時刻はキューブの時計で積む・落ちたら抜け", () => {
    const t = new StepTracker();
    t.reset(10);
    let r = t.accept(11, ["R"], [100], 1000, false);
    expect(r.moves.map((m) => [m.name, m.step, m.cubeMs, m.hostMs])).toEqual([["R", 11, 100, 1000]]);
    r = t.accept(13, ["U", "F'", "R"], [50, 70, 100], 1300, false);
    expect(r.moves.map((m) => [m.name, m.cubeMs, m.hostMs, m.recovered])).toEqual([
      ["F'", 170, undefined, true],
      ["U", 220, 1300, false],
    ]);
    expect(t.accept(13, ["U"], [50], 1400, false).moves).toEqual([]); // 同じ知らせ
    expect(t.accept(20, ["L", "L", "L", "L", "L"], [1, 1, 1, 1, 1], 2000, false).gap).toEqual({ step: 20, count: 7 });
    // 通し番号は 255 → 0 で回る
    const u = new StepTracker();
    u.reset(254);
    expect(u.accept(1, ["D", "B", "L"], [5, 5, 5], 0, false).moves.map((m) => m.step)).toEqual([255, 0, 1]);
  });

  it("中層はセンター基準に直す（M U M' = R L' B R' L）", () => {
    const f = new CenterFrame();
    const out = ["M", "U", "M'"].flatMap((n) => f.convert(n)).map((i) => MOVE_NAMES[i]);
    expect(out).toEqual(["R", "L'", "B", "R'", "L"]);
    expect(f.at).toEqual(["U", "R", "F", "D", "L", "B"]);
    // H-perm を中層で回す（M2 U M2 U2 M2 U M2。キューブは M2 を M 2 回で送る）と、面だけの H-perm と同じ状態
    const g = new CenterFrame();
    const sent = "M M U M M U U M M U M M".split(" ");
    const seq = sent.flatMap((n) => g.convert(n));
    expect(g.at).toEqual(["U", "R", "F", "D", "L", "B"]);
    expect(statesEqual(applyMoves(solvedState(), seq), applyMoves(solvedState(), "R2 U2 R U2 R2 U2 R2 U2 R U2 R2"))).toBe(true);
    // E・S も: 4 回でセンターが戻る・E は U D'、S は F' B
    expect(new CenterFrame().convert("E").map((i) => MOVE_NAMES[i])).toEqual(["U", "D'"]);
    expect(new CenterFrame().convert("S'").map((i) => MOVE_NAMES[i])).toEqual(["F", "B'"]);
    // E の後は、芯の F の向きに元の L のセンターがある（E は D の向き: F → R）
    const h = new CenterFrame();
    h.convert("E");
    expect(h.convert("F").map((i) => MOVE_NAMES[i])).toEqual(["L"]);
  });

  it("眠って時計が止まっていたら、時計合わせを分ける（10 分後の手を 114ms 後と知らせた）", () => {
    const t = new StepTracker();
    t.reset(0);
    const moves = [
      ...t.accept(1, ["R"], [100], 1000, false).moves,
      ...t.accept(2, ["U"], [200], 1200, false).moves,
      ...t.accept(3, ["R"], [114], 583985, false).moves,
      ...t.accept(4, ["U"], [150], 584135, false).moves,
    ];
    expect(moves[1].run).toBe(moves[0].run);
    expect(moves[2].run).not.toBe(moves[1].run);
    expect(moves[3].run).toBe(moves[2].run);
    expect(moveTimes(moves, fitClock(moves))).toEqual([1000, 1200, 583985, 584135]);
  });

  it("時計合わせ: 受けた時刻 − キューブの時計 のいちばん小さい値", () => {
    const t = new StepTracker();
    t.reset(0);
    const moves = [];
    let cube = 0;
    for (let i = 1; i <= 40; i++) {
      const d = 80 + ((i * 37) % 120);
      cube += d;
      const lat = 15 + ((i * 53) % 60);
      moves.push(...t.accept(i, ["R"], [d], 5000 + cube + lat, false).moves);
    }
    const fit = fitClock(moves);
    const run = [...fit.runs.values()][0];
    const minLat = Math.min(...Array.from({ length: 40 }, (_, i) => 15 + (((i + 1) * 53) % 60)));
    expect(run.offset).toBe(5000 + minLat);
    const ts = moveTimes(moves, fit);
    expect(ts[5]).toBe(moves[5].cubeMs + 5000 + minLat);
  });
});

// キューブのまね: 正しい鍵の問い合わせにだけ答え、手を送る（抜けを作って履歴の取り寄せも試す）
function fakeCube(mac: string, name: string) {
  const c = moyuCipher(mac);
  let notify: (b: Uint8Array, t: number, h?: number) => void = () => {};
  let clock = 0;
  let step = 5;
  let state = solvedState();
  const history: { m: string; d: number }[] = [];
  const sent: Uint8Array[] = [];
  const send = (raw: Uint8Array) => {
    clock += 3;
    notify(c.encrypt(raw), clock, clock / 1000 - 0.002);
  };
  const facelets = () => Array.from(state, (x) => "URFDLB"[x]).join("");
  const link: BleLink = {
    name,
    manufacturer: [],
    async write(enc) {
      sent.push(enc);
      const raw = c.decrypt(enc);
      if (raw[0] === Op.Info) send(v5Info(name.slice(0, 8)));
      else if (raw[0] === Op.Status) send(v5Status(facelets(), step));
      else if (raw[0] === Op.Power) send(command(Op.Power, 77, 0));
      else if (raw[0] === Op.MoveHistory) {
        // 版 5 の履歴: 新しい順に 6 手
        const w = new BitWriter().write(8, Op.MoveHistory);
        const last = history.slice(-6).reverse();
        for (let i = 0; i < 6; i++) w.write(16, last[i]?.d ?? 0);
        w.write(8, step);
        for (let i = 0; i < 6; i++) w.write(5, V5_FACE.indexOf((last[i]?.m ?? "F")[0]) * 2 + (last[i]?.m.endsWith("'") ? 1 : 0));
        send(w.bytes());
      }
    },
    onNotify: (f) => {
      notify = f;
    },
    onDisconnect: () => {},
    close: async () => {},
  };
  return {
    link,
    sent,
    /** 1 手回す（drop: 知らせを落とす） */
    turn(m: string, d: number, drop = false) {
      clock += d;
      step = (step + 1) % 256;
      history.push({ m, d });
      state = applyMoves(state, m);
      const last = history.slice(-5).reverse();
      const raw = v5Move(
        step,
        last.map((x) => x.m),
        last.map((x) => x.d),
      );
      if (drop) return;
      clock += 20; // Bluetooth の遅れ
      notify(c.encrypt(raw), clock, clock / 1000);
      clock -= 20;
    },
    get state() {
      return state;
    },
  };
}

describe("つなぐ流れ（キューブのまね）", () => {
  it("名前の末尾から鍵を見つけ、手を受け、記録から同じ手を読み直せる", async () => {
    const mac = "CF:30:16:02:AB:CD"; // 名前の候補の 3 番目（MY32 は 01・00・02 の順）
    const cube = fakeCube(mac, "WCU_MY32_ABCD");
    let now = 0;
    const s = new MoyuSession(cube.link, {}, () => (now += 1));
    await s.start(3000);
    expect(s.log.mac).toBe(mac);
    expect(s.log.format).toBe(5);
    const alg = "R U R' U' F' L D B'";
    for (const m of alg.split(" ")) cube.turn(m, 150);
    // 2 手続けて落とす → 次の知らせに 3 手入っているので取り戻せる
    cube.turn("R", 120, true);
    cube.turn("U", 120, true);
    cube.turn("F", 120);
    // 7 手続けて落とす → 履歴（6 手）でも足りない → 状態から数え直す（抜けとして残る）
    for (const m of ["L", "L'", "D", "D'", "B", "B'", "U"]) cube.turn(m, 100, true);
    cube.turn("U'", 100);
    await new Promise((r) => setTimeout(r, 700));
    const d = s.decoder!.out;
    const names = d.moves.map((m) => m.name);
    expect(names.slice(0, 11)).toEqual([...alg.split(" "), "R", "U", "F"]);
    expect(d.gaps.filter((g) => g.lost).length).toBe(1);
    expect(d.states.length).toBe(2);
    // 記録だけから読み直す（鍵も記録の候補から見つける）
    const log: SmartCubeLog = JSON.parse(JSON.stringify({ ...s.log, mac: null, format: null }));
    const again = decodeLog(log);
    expect(again.mac).toBe(mac);
    expect(again.moves.map((m) => m.name)).toEqual(names);
    // 2 回目の状態はキューブの本当の状態
    const last = again.states[again.states.length - 1].facelets;
    const st = Uint8Array.from([...last].map((ch) => "URFDLB".indexOf(ch)));
    const expected = applyMoves(solvedState(), parseMoves(`${alg} R U F L L' D D' B B' U U'`));
    expect(statesEqual(st, expected)).toBe(true);
    // 違う鍵の候補で送った問い合わせは、キューブ（正しい鍵）から見て命令の範囲の外
    const c = moyuCipher(mac);
    const probes = s.log.packets.filter((p) => p.d === "tx").map((p) => c.decrypt(fromHex(p.x))[0]);
    expect(probes.every((op) => op < 0x80 || [Op.Info, Op.Status, Op.Power, Op.MoveHistory].includes(op as 0xa1))).toBe(true);
  });
});
