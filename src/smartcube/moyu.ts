// MoYu のスマートキューブ（WCU の名前: WeiLong V10 AI・V11 AI・Super WeiLong V2 AI など）の Bluetooth の通信の形と暗号。
// 実機ではまだ確かめていない（2026-12 時点で手元にない）。中身は公開の実装から:
//   - csTimer src/js/hardware/moyu32cube.js（サービスの UUID・基の鍵と IV・鍵の作り方・パケットのビットの並び）
//   - btcube-web 2.0.1（MIT。Copyright (c) 2025 Simon Kelly ほか）src/moyu: 形の版 4・5 の読み方・履歴の取り寄せ・
//     名前の末尾 4 桁から MAC の候補を作る・間違った鍵で送っても害のない問い合わせを作る（probePacket）
// 確かめは tests/smartcubeMoyu.test.ts（暗号は Node の crypto と btcube-web の作った値、形はビットを組み立てて読む）。
//
// 暗号: AES-128。鍵と IV = 基の値の先頭 6 バイトに MAC を逆順に足して 255 で割った余り。20 バイトのパケットは、先頭 16 バイトと
// 末尾 16 バイト（重なる）をそれぞれ「IV と XOR → AES」する（CBC の 1 ブロックを 2 回。復号は末尾が先）
import { type AesKey, decryptBlock, encryptBlock, expandKey } from "./aes";

export const MOYU_SERVICE = "0783b03e-7735-b5a0-1760-a305d2795cb0";
export const MOYU_READ = "0783b03e-7735-b5a0-1760-a305d2795cb1"; // 知らせ（notify）
export const MOYU_WRITE = "0783b03e-7735-b5a0-1760-a305d2795cb2";
/** 名前の始まり（WCU_MY32_xxxx・WCU_MY33_xxxx など。古い形は WCU_MY0x） */
export const MOYU_NAME_PREFIXES = ["WCU_MY3", "WCU_MY0"];

export const KEY_BASE = Uint8Array.from([0x15, 0x77, 0x3a, 0x5c, 0x67, 0x0e, 0x2d, 0x1f, 0x17, 0x67, 0x2a, 0x13, 0x9b, 0x67, 0x52, 0x57]);
export const IV_BASE = Uint8Array.from([0x11, 0x23, 0x26, 0x25, 0x86, 0x2a, 0x2c, 0x3b, 0x55, 0x06, 0x7f, 0x31, 0x7e, 0x67, 0x21, 0x57]);

export const Op = {
  Disconnect: 0xa0,
  Info: 0xa1,
  Reset: 0xa2,
  Status: 0xa3,
  Power: 0xa4,
  Move: 0xa5,
  MoveGyro: 0xa6,
  MoveExtend: 0xa7,
  MoveHistory: 0xa8,
  MoveTime: 0xa9,
  BindAccount: 0xaa,
  Gyro: 0xab,
  GyroOperation: 0xac,
  ChangeName: 0xad,
  Solving: 0xae,
} as const;

/** パケットの形の版（btcube-web の呼び方）。5 = WCU_MY32 の形（csTimer と同じ）・4 = 古い形（6 手・ピースで状態・中層の手あり） */
export type MoyuVersion = 4 | 5;

// ---- MAC ----

export function normalizeMac(mac: string): string {
  const c = mac.trim().replace(/[:-]/g, "");
  if (!/^[0-9a-f]{12}$/i.test(c)) throw new Error(`MAC の形が違います: ${mac}`);
  return Array.from({ length: 6 }, (_, i) => c.slice(i * 2, i * 2 + 2).toUpperCase()).join(":");
}
const macBytes = (mac: string) => normalizeMac(mac).split(":").map((x) => Number.parseInt(x, 16));

/**
 * 広告のメーカーのデータ（先頭 2 バイトが会社の番号。iOS の CBAdvertisementDataManufacturerDataKey と同じ形）から MAC の候補。
 * csTimer は会社の番号の後ろの末尾 6 バイト、btcube-web は 3 バイト目から 6 バイトを逆順に読む（長さ 9 なら同じ）。両方を候補にする
 */
export function macFromManufacturer(data: Uint8Array): string[] {
  if (data.length < 2 + 6) return [];
  const body = data.subarray(2);
  const out: string[] = [];
  const read = (off: number) =>
    Array.from(body.subarray(off, off + 6))
      .reverse()
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(":")
      .toUpperCase();
  out.push(read(body.length - 6));
  if (body.length >= 9 && body.length - 6 !== 3) out.push(read(3));
  return [...new Set(out)];
}

/**
 * MAC の候補: 広告から読めたもの → 名前の末尾 4 桁（WCU_MY32_ABCD → CF:30:16:0v:AB:CD）。v は機種で違い、
 * MY33 は 2・1・0、ほかは 1・0・2 の順（btcube-web。csTimer は 0 だけ）。どれが合うかは返事が読めるかで決める（handshake）
 */
export function macCandidates(name: string, advertised: readonly string[] = []): string[] {
  const out = advertised.map(normalizeMac);
  const m = /_([0-9a-f]{4})$/i.exec(name.trim());
  if (m) {
    const order = /^WCU_MY33_/i.test(name.trim()) ? [2, 1, 0] : [1, 0, 2];
    for (const v of order) out.push(normalizeMac(`CF:30:16:0${v}:${m[1].slice(0, 2)}:${m[1].slice(2)}`));
  }
  return [...new Set(out)];
}

// ---- 暗号 ----

export interface MoyuCipher {
  mac: string;
  encrypt(raw: Uint8Array): Uint8Array;
  decrypt(enc: Uint8Array): Uint8Array;
}

export function deriveKeyIv(mac: string): { key: Uint8Array; iv: Uint8Array } {
  const salt = macBytes(mac);
  const key = KEY_BASE.slice();
  const iv = IV_BASE.slice();
  for (let i = 0; i < 6; i++) {
    key[i] = (key[i] + salt[5 - i]) % 255;
    iv[i] = (iv[i] + salt[5 - i]) % 255;
  }
  return { key, iv };
}

export function moyuCipher(mac: string): MoyuCipher {
  const { key, iv } = deriveKeyIv(mac);
  const w: AesKey = expandKey(key);
  const enc1 = (d: Uint8Array, off: number) => {
    const b = d.slice(off, off + 16);
    for (let i = 0; i < 16; i++) b[i] ^= iv[i];
    d.set(encryptBlock(w, b), off);
  };
  const dec1 = (d: Uint8Array, off: number) => {
    const b = decryptBlock(w, d.subarray(off, off + 16));
    for (let i = 0; i < 16; i++) b[i] ^= iv[i];
    d.set(b, off);
  };
  return {
    mac: normalizeMac(mac),
    encrypt(raw) {
      if (raw.length < 16) throw new Error("16 バイトより短いパケットは暗号にできない");
      const d = raw.slice();
      enc1(d, 0);
      if (d.length > 16) enc1(d, d.length - 16);
      return d;
    },
    decrypt(enc) {
      if (enc.length < 16) throw new Error("16 バイトより短いパケット");
      const d = enc.slice();
      if (d.length > 16) dec1(d, d.length - 16);
      dec1(d, 0);
      return d;
    },
  };
}

// ---- 送るもの ----

/** 20 バイトの問い合わせ（[0] = 種類、続けて値、残りは 0） */
export function command(op: number, ...params: number[]): Uint8Array {
  if (params.length > 19 || [op, ...params].some((v) => !Number.isInteger(v) || v < 0 || v > 255)) throw new Error("問い合わせの値が違う");
  const out = new Uint8Array(20);
  out[0] = op;
  out.set(params, 1);
  return out;
}

/**
 * MAC の候補の 1 つで暗号にした問い合わせ。間違った鍵のキューブがこれを復号すると別の命令（0xA2 = 状態を書き換える など）になりうるので、
 * 末尾の 2 バイト（中身に使われない）を変えて、ほかの候補の鍵で復号したときの種類が 0x80 未満（命令の範囲の外）になるものを選ぶ（btcube-web と同じ）
 */
export function probePacket(candidate: MoyuCipher, all: readonly MoyuCipher[], op: number): Uint8Array {
  const req = command(op);
  for (let nonce = 0; nonce < 65536; nonce++) {
    req[18] = nonce >> 8;
    req[19] = nonce & 255;
    const enc = candidate.encrypt(req);
    if (all.every((o) => o === candidate || o.mac === candidate.mac || o.decrypt(enc)[0] < 0x80)) return enc;
  }
  throw new Error("害のない問い合わせを作れなかった");
}

// ---- 読むもの ----

class Bits {
  off = 0;
  constructor(private readonly b: Uint8Array) {}
  get left(): number {
    return this.b.length * 8 - this.off;
  }
  read(n: number): number {
    if (n > this.left) throw new Error("パケットが短い");
    let v = 0;
    for (let i = 0; i < n; i++, this.off++) v = v * 2 + ((this.b[this.off >> 3] >> (7 - (this.off & 7))) & 1);
    return v;
  }
  array(count: number, n: number): number[] {
    return Array.from({ length: count }, () => this.read(n));
  }
}

export interface Quaternion {
  w: number;
  x: number;
  y: number;
  z: number;
}

export interface MoyuPacket {
  op: number;
  /** 手の通し番号（0〜255 で回る） */
  step?: number;
  /** 54 マスの色（URFDLB の文字。Kociemba の順 = このアプリの facelet 番号と同じ並び） */
  facelets?: string;
  /** 新しい順の手（[0] がいちばん新しい）。"R" "R'"、版 4 は中層 "M" "E" "S" も */
  moves?: string[];
  /** moves[i] とその 1 つ前の手の間の ms（キューブの時計） */
  durations?: number[];
  battery?: number;
  charging?: boolean;
  name?: string;
  hardware?: string;
  firmware?: string;
  gyro?: boolean;
  quaternion?: Quaternion;
}

const FACE_V5 = "FBUDLRMES";
const FACE_V4 = "URFDLBMES";

function moveName(code: number, version: MoyuVersion): string {
  const f = (version === 4 ? FACE_V4 : FACE_V5)[code >> 1];
  if (!f) throw new Error("ありえない手の番号（鍵が違う）");
  return f + (code & 1 ? "'" : "");
}

function readFaceletsV5(r: Bits): string {
  const faces = Array.from({ length: 6 }, (_, face) => {
    const v = r.array(8, 3).map((x) => {
      if (x > 5) throw new Error("ありえない色（鍵が違う）");
      return "FBUDLR"[x];
    });
    v.splice(4, 0, "FBUDLR"[face]);
    return v.join("");
  });
  return [2, 5, 0, 3, 4, 1].map((i) => faces[i]).join("");
}

// 版 4 の状態はピース（btcube-web の cubies.ts）
const CORNERS = [
  [8, 9, 20],
  [6, 18, 38],
  [0, 36, 47],
  [2, 45, 11],
  [29, 26, 15],
  [27, 44, 24],
  [33, 53, 42],
  [35, 17, 51],
];
const EDGES = [
  [5, 10],
  [7, 19],
  [3, 37],
  [1, 46],
  [32, 16],
  [28, 25],
  [30, 43],
  [34, 52],
  [23, 12],
  [21, 41],
  [50, 39],
  [48, 14],
];
export function cubiesToFacelets(cp: number[], co: number[], ep: number[], eo: number[]): string {
  const out = [..."URFDLB"].flatMap((f) => Array<string>(9).fill(f));
  for (const [pos, pieces, ori, mod] of [
    [CORNERS, cp, co, 3],
    [EDGES, ep, eo, 2],
  ] as const) {
    if (new Set(pieces).size !== pos.length) throw new Error("ありえないピースの並び（鍵が違う）");
    for (let i = 0; i < pos.length; i++) {
      if (!pos[pieces[i]] || ori[i] >= mod) throw new Error("ありえないピース（鍵が違う）");
      for (let j = 0; j < mod; j++) out[pos[i][(j + ori[i]) % mod]] = "URFDLB"[Math.floor(pos[pieces[i]][j] / 9)];
    }
  }
  return out.join("");
}

/** 復号した 20 バイトを読む。形が合わない（鍵が違う・知らない形）ときは例外 */
export function parsePacket(raw: Uint8Array, version: MoyuVersion): MoyuPacket {
  if (raw.length !== 20) throw new Error("パケットは 20 バイト");
  const r = new Bits(raw);
  const p: MoyuPacket = { op: r.read(8) };
  switch (p.op) {
    case Op.Info: {
      p.name = String.fromCharCode(...r.array(version === 4 ? 6 : 8, 8)).replace(/\0+$/, "");
      if (!/^[\x20-\x7e]+$/.test(p.name)) throw new Error("名前が読めない（鍵が違う）");
      p.hardware = r.array(2, 8).join(".");
      p.firmware = r.array(2, 8).join(".");
      const [, gyro] = r.array(5, 1);
      p.gyro = !!gyro;
      if (version === 5) p.step = r.read(8);
      break;
    }
    case Op.Status:
    case Op.Reset:
    case Op.Solving: {
      if (version === 5) {
        p.facelets = readFaceletsV5(r);
        if (p.op === Op.Status) p.step = r.read(8);
      } else {
        if (p.op !== Op.Status) break;
        p.battery = r.read(8);
        p.charging = r.read(8) === 1;
        p.step = r.read(8);
        const ep = r.array(12, 4);
        const eo = r.array(12, 1);
        const co = r.array(8, 2);
        const cp = r.array(8, 3);
        p.facelets = cubiesToFacelets(cp, co, ep, eo);
      }
      break;
    }
    case Op.Power:
      p.battery = r.read(8);
      p.charging = r.read(8) === 1;
      break;
    case Op.Move:
    case Op.MoveGyro:
    case Op.MoveExtend:
    case Op.MoveHistory: {
      if (p.op === Op.MoveHistory && version === 4) {
        // 版 4 の履歴: 数・通し番号・手（5 ビットずつ）。時刻はない（MoveTime で別に）
        const count = r.read(8);
        p.step = r.read(8);
        if (count > Math.floor(r.left / 5)) throw new Error("履歴が短い");
        p.moves = r.array(count, 5).map((c) => moveName(c, version));
        break;
      }
      if (version === 5 && (p.op === Op.MoveGyro || p.op === Op.MoveExtend)) break; // 版 5 にはない
      const count = version === 5 && p.op === Op.Move ? 5 : 6;
      p.durations = r.array(count, 16);
      p.step = r.read(8);
      p.moves = r.array(count, 5).map((c) => moveName(c, version));
      break;
    }
    case Op.Gyro: {
      if (version === 5) {
        const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const [w, x, y, z] = [1, 5, 9, 13].map((o) => v.getInt32(o, true) / 2 ** 30);
        p.quaternion = { w, x, y: -z, z: y };
      }
      break;
    }
    case Op.GyroOperation:
      if (version === 5) {
        r.read(8);
        p.gyro = !!r.read(8);
      }
      break;
    case Op.Disconnect:
    case Op.MoveTime:
    case Op.BindAccount:
    case Op.ChangeName:
      break;
    default:
      throw new Error(`知らない種類 0x${p.op.toString(16)}（鍵が違う？）`);
  }
  if (p.battery !== undefined && p.battery > 100) throw new Error("ありえない電池の値（鍵が違う）");
  return p;
}

/** 履歴の問い合わせ（step = 欲しい最後の手の通し番号） */
export function historyCommand(version: MoyuVersion, step: number, count: number): Uint8Array {
  return version === 4 ? command(Op.MoveHistory, Math.min(27, count), step) : command(Op.MoveHistory, step);
}
