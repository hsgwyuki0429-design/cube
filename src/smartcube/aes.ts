// AES-128 の 1 ブロック（16 バイト）だけの暗号・復号（スマートキューブの通信用: src/smartcube/moyu.ts）。
// WebCrypto は ECB がなく、復号でパディングを求めるので使えない。速さは要らない（1 秒に数十パケット）ので、表は起動時に作る。
// 確かめは tests/smartcubeAes.test.ts（Node の crypto の aes-128-ecb と同じ結果）

const SBOX = new Uint8Array(256);
const INV = new Uint8Array(256);
(() => {
  // GF(2^8) の逆数とアフィン変換で S-box を作る
  let p = 1;
  let q = 1;
  do {
    p = p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0); // p *= 3
    q ^= q << 1; // q /= 3
    q ^= q << 2;
    q ^= q << 4;
    q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
    SBOX[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV[SBOX[i]] = i;
})();

function rotl8(x: number, s: number): number {
  return ((x << s) | (x >> (8 - s))) & 0xff;
}
const xtime = (x: number) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
function gmul(a: number, b: number): number {
  let r = 0;
  while (b) {
    if (b & 1) r ^= a;
    a = xtime(a);
    b >>= 1;
  }
  return r;
}

/** 鍵（16 バイト）を 11 回分の鍵に広げたもの */
export type AesKey = Uint8Array; // 176 バイト

export function expandKey(key: Uint8Array): AesKey {
  if (key.length !== 16) throw new Error("AES-128 の鍵は 16 バイト");
  const w = new Uint8Array(176);
  w.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4];
    let t1 = w[i - 3];
    let t2 = w[i - 2];
    let t3 = w[i - 1];
    if (i % 16 === 0) {
      const t = t0;
      t0 = SBOX[t1] ^ rcon;
      t1 = SBOX[t2];
      t2 = SBOX[t3];
      t3 = SBOX[t];
      rcon = xtime(rcon);
    }
    w[i] = w[i - 16] ^ t0;
    w[i + 1] = w[i - 15] ^ t1;
    w[i + 2] = w[i - 14] ^ t2;
    w[i + 3] = w[i - 13] ^ t3;
  }
  return w;
}

function addRoundKey(s: Uint8Array, w: AesKey, round: number): void {
  for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
}

// 状態は列ごと（s[c*4 + r]）
function shiftRows(s: Uint8Array, inv: boolean): void {
  const t = s.slice();
  for (let r = 1; r < 4; r++) for (let c = 0; c < 4; c++) s[c * 4 + r] = inv ? t[((c - r + 4) % 4) * 4 + r] : t[((c + r) % 4) * 4 + r];
}

function mixColumns(s: Uint8Array, inv: boolean): void {
  const m = inv ? [14, 11, 13, 9] : [2, 3, 1, 1];
  for (let c = 0; c < 4; c++) {
    const a = s.slice(c * 4, c * 4 + 4);
    for (let r = 0; r < 4; r++) {
      s[c * 4 + r] = gmul(a[0], m[(4 - r) % 4]) ^ gmul(a[1], m[(5 - r) % 4]) ^ gmul(a[2], m[(6 - r) % 4]) ^ gmul(a[3], m[(7 - r) % 4]);
    }
  }
}

/** 1 ブロックを暗号にする（in と同じ長さ 16 の新しい配列） */
export function encryptBlock(w: AesKey, input: Uint8Array): Uint8Array {
  const s = input.slice(0, 16);
  addRoundKey(s, w, 0);
  for (let round = 1; round <= 10; round++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
    shiftRows(s, false);
    if (round < 10) mixColumns(s, false);
    addRoundKey(s, w, round);
  }
  return s;
}

/** 1 ブロックを復号する */
export function decryptBlock(w: AesKey, input: Uint8Array): Uint8Array {
  const s = input.slice(0, 16);
  addRoundKey(s, w, 10);
  for (let round = 9; round >= 0; round--) {
    shiftRows(s, true);
    for (let i = 0; i < 16; i++) s[i] = INV[s[i]];
    addRoundKey(s, w, round);
    if (round > 0) mixColumns(s, true);
  }
  return s;
}
