// ArUco ステッカーの A4 印刷用 PDF を作る（docs/stickers/）。
//   node scripts/aruco-stickers.mjs            # 3 つとも
//   node scripts/aruco-stickers.mjs unique54 [出力先]  /  aruco12 [出力先]  /  designs [出力先]
// 符号と色は src/aruco/codes.ts・src/aruco/palette.ts と同じ（tests/aruco.test.ts でこのスクリプトの値と照合する）。
// unique54（マスごとに違う 54 種類）: 1 ページ目 16mm・2 ページ目 15mm（どちらも 2 セット）、3 ページ目は貼り方。向きも決まっている
// aruco12（12 種類）: 1 ページ目 18mm・2 ページ目 15mm（どちらも 2 セット = 108 枚）、3 ページ目は黒地のテストページ（12 種類 × 12/15/18mm）。
// small（小さいシール。src/aruco/design.ts の SMALL_MM）: 1 ページ目は実寸の見本と貼り方、2 ページ目から 1 つの大きさ 1 ページ（54 枚 + 青の別案 2 つ）。
//   node scripts/aruco-stickers.mjs small [出力先] [--mm=7.7,6.7] [--light=白] [--light=青:#5b88d2] [--rim=青:0.8]
//   （--light は明るい所の色: 白・本体・#rrggbb。「色:」を付けるとその面だけ。--rim は枠の外に刷る明るいふちの幅 mm）
// small-rim（6.7mm・6 色とも 0.8mm のふちごと切る 1 ページ。すぐ使う用）: node scripts/aruco-stickers.mjs small-rim
// small-bare（枠なし = 模様だけ。1 ページ目はセンターだけ枠あり、2 ページ目は全部枠なし。6.7mm・帯に切ってから 1 枚ずつ）: node scripts/aruco-stickers.mjs small-bare
// small-all54（枠なし・54 枚とも違う模様で、向きは自由）: node scripts/aruco-stickers.mjs small-all54
// color-chart（刷った色を本体に合わせるための色見本）: node scripts/aruco-stickers.mjs color-chart
// designs（マーカーの配置の候補。src/aruco/design.ts）: 1 ページ目は全案の見本（U 面の 9 枚ずつ）、2 ページ目から 1 案 1 ページ（unique54 の 54 枚・16mm）。
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";

export const CODES = [141, 237, 85, 39, 327, 115, 215, 187, 206, 58, 92, 31];
export const CODES_U54 = [
  [60, 106, 142, 187, 46, 57, 43, 105, 45],
  [126, 207, 237, 175, 222, 231, 215, 111, 125],
  [141, 27, 63, 71, 189, 113, 197, 92, 39],
  [335, 85, 383, 343, 245, 255, 221, 119, 95],
  [10, 18, 58, 5, 12, 3, 17, 33, 6],
  [159, 51, 15, 86, 101, 77, 123, 30, 99],
].flat();
export const COLORS = ["#fafaf8", "#ff6e6e", "#78dc87", "#ffec6e", "#ffaa46", "#7dafff"];
const FACES = ["U", "R", "F", "D", "L", "B"];
const COLOR_NAMES = ["白", "赤", "緑", "黄", "橙", "青"];
const DARK = "#1a1a1a";
const MARGIN = 0.08; // ステッカーの辺に対する色の余白（アプリの合成画像と同じ）
// 54 種類（unique54）と配置の候補のステッカーの辺（mm）。19mm のマスに 16mm（周りに 1.5mm ずつ余裕）
export const STICKER_MM = 16;

// マーカーの配置の候補（src/aruco/design.ts の DESIGNS と同じ。tests/aruco.test.ts で照合）
const CENTER = [[0.5, 0.5]];
const BASE = [
  { key: "standard", label: "現状（1 個・幅 1）", side: 0.84, at: CENTER },
  { key: "half", label: "1 個・幅 1/2", side: 0.42, at: CENTER },
  { key: "third", label: "1 個・幅 1/3", side: 0.28, at: CENTER },
];
export const DESIGNS = [...BASE.map((d) => ({ ...d, ink: "black" })), ...BASE.map((d) => ({ ...d, key: `${d.key}-shade`, label: `${d.label}・濃い同色`, ink: "shade" }))];
export const SHADE = 0.35;
const shadeOf = (hex) => `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * SHADE).toString(16).padStart(2, "0")).join("")}`;

// 1 枚のステッカー（12 種類の ID、左上 x,y、辺 s mm）
const sticker = (id, x, y, s) => drawSticker(CODES[id], COLORS[id % 6], x, y, s);

// 符号 code（3×3 ビット、ビット r*3+c、1 = 明るい）・色 color のステッカー。マーカーの上辺 = ステッカーの上
function drawSticker(code, color, x, y, s) {
  const k = 5;
  const m = s * MARGIN;
  const c = (s - 2 * m) / k;
  let out = `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="${color}"/>`;
  let d = "";
  for (let r = 0; r < k; r++) {
    for (let col = 0; col < k; col++) {
      const inner = r >= 1 && r <= 3 && col >= 1 && col <= 3;
      const light = inner && (code >> ((r - 1) * 3 + col - 1)) & 1;
      if (!light) d += `M${(x + m + col * c).toFixed(3)} ${(y + m + r * c).toFixed(3)}h${c.toFixed(3)}v${c.toFixed(3)}h${(-c).toFixed(3)}z`;
    }
  }
  out += `<path d="${d}" fill="${DARK}"/>`;
  return out;
}

// 配置 design のステッカー（マーカーを design.at に辺 design.side で。暗いマスは黒か同じ色の濃い色）
function drawDesignSticker(code, color, design, x, y, s) {
  const k = 5;
  let out = `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="${color}"/>`;
  let d = "";
  const ds = design.side * s;
  const c = ds / k;
  for (const [cx, cy] of design.at) {
    const x0 = x + cx * s - ds / 2;
    const y0 = y + cy * s - ds / 2;
    for (let r = 0; r < k; r++) {
      for (let col = 0; col < k; col++) {
        const inner = r >= 1 && r <= 3 && col >= 1 && col <= 3;
        const light = inner && (code >> ((r - 1) * 3 + col - 1)) & 1;
        if (!light) d += `M${(x0 + col * c).toFixed(3)} ${(y0 + r * c).toFixed(3)}h${c.toFixed(3)}v${c.toFixed(3)}h${(-c).toFixed(3)}z`;
      }
    }
  }
  out += `<path d="${d}" fill="${design.ink === "shade" ? shadeOf(color) : DARK}"/>`;
  return out;
}

// 切る位置の目印: ステッカーどうしは隙間なく並べ、境目の延長に、ブロックの外側だけ短い線を引く
// （ステッカーの上に線を引くと、切りずれたときに線が残る）
function cutMarks(x0, y0, n, s) {
  const w = n * s;
  const L = 2.5;
  const o = 0.8; // ブロックから離す
  let out = "";
  for (let i = 0; i <= n; i++) {
    const p = i * s;
    out += `<line x1="${x0 - o - L}" y1="${y0 + p}" x2="${x0 - o}" y2="${y0 + p}"/><line x1="${x0 + w + o}" y1="${y0 + p}" x2="${x0 + w + o + L}" y2="${y0 + p}"/>`;
    out += `<line x1="${x0 + p}" y1="${y0 - o - L}" x2="${x0 + p}" y2="${y0 - o}"/><line x1="${x0 + p}" y1="${y0 + w + o}" x2="${x0 + p}" y2="${y0 + w + o + L}"/>`;
  }
  return `<g stroke="#888" stroke-width="0.15">${out}</g>`;
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const text = (x, y, str, size = 3.2, extra = "") => `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${esc(str)}</text>`;

// 1 面ぶん（3×3、真ん中がセンター）のブロック
function faceBlock(face, x, y, s) {
  let out = text(x, y - 4.2, `${FACES[face]} 面（${COLOR_NAMES[face]}）`, 3);
  out += cutMarks(x, y, 3, s);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += sticker(face + (r === 1 && c === 1 ? 6 : 0), x + c * s, y + r * s, s);
  return out;
}

// ステッカーのページ: 6 面 × sets セット
function stickerPage(s, sets) {
  const block = 3 * s;
  const colGap = 10;
  const cols = 3;
  const W = 210;
  const x0 = (W - (cols * block + (cols - 1) * colGap)) / 2;
  let out = text(x0, 14, `CubeVision ArUco ステッカー（12 種類・3×3）  ${s}mm × ${sets * 54} 枚（${sets} セット）`, 4.2, 'font-weight="bold"');
  out += text(x0, 20, "真ん中がセンター用（印が他と違います）。センター以外の 8 枚はどこに貼っても、どの向きでもかまいません。", 2.9);
  out += text(x0, 24.5, "揃った状態のキューブに、その面のセンターの色と同じ色のステッカーを貼ります（例: 白のセンターの面に白の 9 枚）。", 2.9);
  let y = 37;
  for (let set = 0; set < sets; set++) {
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < cols; col++) out += faceBlock(row * 3 + col, x0 + col * (block + colGap), y, s);
      y += block + 10;
    }
  }
  return out;
}

// テストページ: 黒地に 12 種類 × 3 つの大きさ（アプリの「ArUco」→ テストモードで写す）
function testPage() {
  const sizes = [12, 15, 18];
  let out = text(15, 14, "テストページ（12 種類 × 12 / 15 / 18mm）", 4.2, 'font-weight="bold"');
  out += text(15, 20, "アプリの「ArUco」画面 → 符号「12 種類（3×3）」・シート「テストページ（12 種類）」で、このページを撮って検出率を確かめます。", 2.9);
  out += text(15, 24.5, "黒い紙の上に置いたのと同じ条件（黒い台）にしてあります。どの大きさがよく読めるかで、貼る大きさを決めてください。", 2.9);
  const top = 32;
  const bg = { x: 12, y: top, w: 186 };
  let marks = "";
  let y = top + 8;
  for (const s of sizes) {
    marks += `<text x="${bg.x + 4}" y="${y - 2}" font-size="3" fill="#ddd">${s}mm</text>`;
    const gap = 3;
    const perRow = Math.floor((bg.w - 8 + gap) / (s + gap));
    const rowW = perRow * s + (perRow - 1) * gap;
    const x0 = bg.x + (bg.w - rowW) / 2;
    for (let i = 0; i < 12; i++) {
      const r = Math.floor(i / perRow);
      const c = i % perRow;
      const x = x0 + c * (s + gap);
      const yy = y + r * (s + gap + 4);
      marks += sticker(i, x, yy, s);
      marks += `<text x="${x + s / 2}" y="${yy + s + 3}" font-size="2.4" fill="#aaa" text-anchor="middle">${FACES[i % 6]}${i >= 6 ? "中" : ""}</text>`;
    }
    y += Math.ceil(12 / perRow) * (s + gap + 4) + 8;
  }
  out += `<rect x="${bg.x}" y="${bg.y}" width="${bg.w}" height="${y - top - 4}" fill="#141414"/>${marks}`;
  const notes = [
    "印刷と貼り方",
    "・印刷は「実際のサイズ（100%）」で（「用紙に合わせる」にしない）。ステッカーの辺が 18mm / 15mm になっているか定規で確かめてください。",
    "・光沢のないステッカー用紙が向いています。光沢紙は照明が映り込むと、その間は読めません。",
    "・外側の目印を結んだ線（ステッカーの境目）で切ります。模様の外側の色の縁は切り落とさないでください（黒い枠を、キューブの黒い部分と見分けるのに必要）。",
    "・1 マスに収まる大きさに（56〜57mm のキューブは 1 マスが約 19mm。18mm でほぼいっぱい、15mm は余裕あり）。",
    "・揃った状態で、各面にセンターと同じ色の 9 枚を貼ります。真ん中のマスに「中」の印（センター用）、ほかの 8 枚は位置も向きも自由です。",
    "・アプリの 設定 → ステッカー を「ArUco マーカー（12 種類・3×3）」にします。揃った状態から始めればスキャンはいりません。",
  ];
  notes.forEach((n, i) => (out += text(15, y + 6 + i * 5.5, n, i === 0 ? 3.6 : 2.8, i === 0 ? 'font-weight="bold"' : "")));
  return out;
}

// ---- マスごとに違う 54 種類 ----
// 揃った状態で、ブロックの上辺を向ける面（U は B 側、D は F 側、側面は U 側。src/cube/model.ts の ROWDIR の逆）
const UP_SIDE = [5, 0, 0, 2, 0, 0];

function uniqueBlock(face, x, y, s) {
  let out = text(x, y - 4.2, `${FACES[face]} 面（${COLOR_NAMES[face]}）  ↑ ${COLOR_NAMES[UP_SIDE[face]]}の面の側`, 3);
  out += cutMarks(x, y, 3, s);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += drawSticker(CODES_U54[face * 9 + r * 3 + c], COLORS[face], x + c * s, y + r * s, s);
  return out;
}

function uniquePage(s, sets) {
  const block = 3 * s;
  const colGap = 10;
  const cols = 3;
  const x0 = (210 - (cols * block + (cols - 1) * colGap)) / 2;
  let out = text(x0, 14, `CubeVision ArUco ステッカー（54 種類・3×3・マスごとに違う）  ${s}mm × ${sets} セット`, 4.2, 'font-weight="bold"');
  out += text(x0, 20, "1 枚ずつ貼る場所と向きが決まっています。ブロックの並びのまま、ブロックの上辺を「↑」の面の側に向けて貼ります（3 ページ目）。", 2.9);
  out += text(x0, 24.5, "切ると向きが分からなくなるので、1 段（3 枚）ずつ切り、左から順に、1 枚ずつ切り離しながら貼るのがおすすめです。", 2.9);
  let y = 37;
  for (let set = 0; set < sets; set++) {
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < cols; col++) out += uniqueBlock(row * 3 + col, x0 + col * (block + colGap), y, s);
      y += block + 10;
    }
  }
  return out;
}

function uniqueGuide() {
  const lines = [
    ["貼り方（54 種類・マスごとに違う）", 4.2, true],
    ["", 2, false],
    ["1. キューブを揃えて、白を上・緑を手前にして持ちます。", 3, false],
    ["2. 側面（緑・赤・青・橙）: その面を正面から見て、ブロックの上の段をキューブの上（白）の側にし、", 3, false],
    ["   ブロックの並びのまま貼ります。", 3, false],
    ["3. 白の面: 緑を手前にしたまま上からのぞき、ブロックの上の段を奥（青）の側にして貼ります。", 3, false],
    ["4. 黄の面: キューブを奥へ 90° 倒して黄を手前に向け（緑が上になる）、ブロックの上の段を上（緑）の", 3, false],
    ["   側にして貼ります。", 3, false],
    ["5. 1 枚ずつ上の向きが決まっています。印刷したまま回さずに貼ってください。", 3, false],
    ["", 2, false],
    ["アプリの 設定 → ステッカー を「ArUco マーカー（54 種類・3×3・マスごとに違う）」にします。", 3, false],
    ["揃った状態から始めればスキャンはいりません。1 枚のマーカーの番号と向きから、その面の真ん中の位置が", 3, false],
    ["分かるので、センターや他のマスが指で隠れても面を組み立てられます。", 3, false],
    ["", 2, false],
    ["印刷は「実際のサイズ（100%）」で（「用紙に合わせる」にしない）。光沢のないステッカー用紙が向いています。", 3, false],
    ["外側の目印を結んだ線（ステッカーの境目）で切ります。模様の外側の色の縁は切り落とさないでください", 3, false],
    ["（黒い枠を、キューブの黒い部分と見分けるのに必要）。", 3, false],
    ["1 マスに収まる大きさに（56〜57mm のキューブは 1 マスが約 19mm。16mm で周りに 1.5mm ずつ余裕、15mm はもう少し余裕）。", 3, false],
  ];
  let out = "";
  lines.forEach(([t, size, bold], i) => (out += text(15, 20 + i * 6, t, size, bold ? 'font-weight="bold"' : "")));
  // 展開図: 揃った状態で、各ブロックの上辺がどちらを向くか（緑を手前に置いた展開図。U は上、D は下、L R B は横）
  const s = 9;
  const B = 3 * s;
  const ox = 40;
  const oy = 150;
  const at = { 0: [1, 0], 4: [0, 1], 2: [1, 1], 1: [2, 1], 5: [3, 1], 3: [1, 2] };
  for (const [f, [cx, cy]] of Object.entries(at)) {
    const x = ox + cx * (B + 5);
    const y = oy + cy * (B + 5);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += drawSticker(CODES_U54[Number(f) * 9 + r * 3 + c], COLORS[Number(f)], x + c * s, y + r * s, s);
    out += text(x + B / 2, y - 1.2, `${FACES[Number(f)]}（${COLOR_NAMES[Number(f)]}）`, 2.6, 'text-anchor="middle"');
  }
  out += text(15, oy + 3 * (B + 5) + 6, "揃った状態の展開図（緑を手前に置いて開いたところ）。各ブロックはこの向きで貼ります。", 3, "");
  return out;
}

// ---- マーカーの配置の候補（unique54） ----
function designBlock(design, face, x, y, s, title) {
  let out = text(x, y - 4.2, title, 3);
  out += cutMarks(x, y, 3, s);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += drawDesignSticker(CODES_U54[face * 9 + r * 3 + c], COLORS[face], design, x + c * s, y + r * s, s);
  return out;
}

// 1 ページ目: 全案の見本（1 案 1 行、6 色を 1 枚ずつ、16mm）
function designsOverview() {
  const s = STICKER_MM;
  let out = text(15, 14, `ステッカーの中のマーカーの配置の候補（54 種類・3×3・マスごとに違う）  ${STICKER_MM}mm`, 4.2, 'font-weight="bold"');
  out += text(15, 20, "2 ページ目から 1 案 1 ページ（54 枚）。試す案のページだけ印刷します。貼り方は cubevision_unique54_stickers.pdf の 3 ページ目と同じです。", 2.9);
  DESIGNS.forEach((d, i) => {
    const y = 30 + i * 25;
    out += text(15, y + s / 2 + 1, `${i + 1}. ${d.label}`, 3);
    for (let f = 0; f < 6; f++) out += drawDesignSticker(CODES_U54[f * 9 + ((f * 2 + 1) % 9)], COLORS[f], d, 72 + f * (s + 1.5), y, s);
  });
  return out;
}

function designPage(design) {
  const s = STICKER_MM;
  const block = 3 * s;
  const colGap = 10;
  const x0 = (210 - (3 * block + 2 * colGap)) / 2;
  let out = text(x0, 14, `CubeVision ArUco ステッカー（54 種類）  配置: ${design.label}  ${s}mm × 1 セット`, 4.2, 'font-weight="bold"');
  out += text(x0, 20, "貼る場所と向きは cubevision_unique54_stickers.pdf と同じ（ブロックの上辺を「↑」の面の側に向けて、並びのまま貼る）。", 2.9);
  let y = 37;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      const f = row * 3 + col;
      out += designBlock(design, f, x0 + col * (block + colGap), y, s, `${FACES[f]} 面（${COLOR_NAMES[f]}）  ↑ ${COLOR_NAMES[UP_SIDE[f]]}の面の側`);
    }
    y += block + 14;
  }
  return out;
}

// ---- 小さいシール（unique54。黒い枠の外に余白なし） ----
export const SMALL_MM = [12, 10.7, 9.5, 7.7, 6.7]; // src/aruco/design.ts の SMALL_MM と同じ（tests/smallSticker.test.ts で照合）
const NOW_MM = STICKER_MM * 0.84; // 今のシールの黒い枠の外側の一辺
const rgbHex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
// キューブ本体と同じに見える刷り色（スマートキューブの写真 6 枚から）。青は本体が暗く、黒い枠と見分けにくいので、明るめの青にふちを付けるのが一番読める（ふちなしは LiveDetector.blueBody で読む）
export const BODY = [rgbHex(255, 255, 246), rgbHex(193, 31, 29), rgbHex(0, 196, 74), rgbHex(255, 255, 0), rgbHex(255, 140, 0), rgbHex(13, 71, 146)];
const BRIGHT_BLUE = rgbHex(91, 136, 210);
const WHITE = "#ffffff";
const BLUES = [
  { name: "明るめの青・ふちあり", light: BRIGHT_BLUE, rim: 0.8 },
  { name: "白い模様・白いふち", light: WHITE, rim: 0.8 },
  { name: "本体と同じ青・ふちなし", light: BODY[5], rim: 0 },
];
const smallLooks = () => BODY.map((light, f) => (f === 5 ? { ...BLUES[0] } : { light, rim: 0 }));
// --light・--rim・--mm
function smallArgs(args) {
  const looks = smallLooks();
  let mm = SMALL_MM;
  for (const a of args) {
    const [, key, value] = /^--(\w+)=(.+)$/.exec(a) ?? [];
    if (key === "mm") {
      mm = value.split(",").map(Number);
      if (!mm.every((v) => v >= 4 && v <= 15)) throw new Error(`大きさは 4〜15mm で: ${a}`);
      continue;
    }
    const [v, name] = value ? value.split(":").reverse() : [];
    const faces = name ? [COLOR_NAMES.indexOf(name)] : [0, 1, 2, 3, 4, 5];
    if ((key !== "light" && key !== "rim") || faces[0] < 0) throw new Error(`知らない指定: ${a}`);
    if (key === "rim" && !(Number(v) >= 0 && Number(v) <= 3)) throw new Error(`ふちは 0〜3mm で: ${a}`);
    if (key === "light" && v !== "白" && v !== "本体" && !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`色は 白・本体・#rrggbb で: ${a}`);
    for (const f of faces) {
      if (key === "rim") looks[f].rim = Number(v);
      else looks[f].light = v === "白" ? WHITE : v === "本体" ? BODY[f] : v;
    }
  }
  return { mm, looks };
}

// 黒い枠の左上が x, y のマーカー（明るいマスは 1 つにつないだ形で塗る: マスの境目に黒い筋を出さない）
function smallMarker(code, light, x, y, mm) {
  const c = mm / 5;
  let d = "";
  for (let r = 0; r < 3; r++)
    for (let col = 0; col < 3; col++) {
      if (!((code >> (r * 3 + col)) & 1)) continue;
      // 右・下の明るいマスには少し重ねる
      const w = c + (col < 2 && (code >> (r * 3 + col + 1)) & 1 ? 0.05 : 0);
      const h = c + (r < 2 && (code >> ((r + 1) * 3 + col)) & 1 ? 0.05 : 0);
      d += `M${(x + (col + 1) * c).toFixed(3)} ${(y + (r + 1) * c).toFixed(3)}h${w.toFixed(3)}v${h.toFixed(3)}h${(-w).toFixed(3)}z`;
    }
  return `<rect x="${x.toFixed(3)}" y="${y.toFixed(3)}" width="${mm}" height="${mm}" fill="${DARK}"/><path d="${d}" fill="${light}"/>`;
}

const SMALL_GAP = 2; // シールとシールの間（切りしろ）。まわりと同じ色で塗り、外側に切りずれても白い紙が出ない
// 1 面ぶん（9 枚）。1 枚ずつ、短い線を結んで切る
function smallBlock(face, look, x, y, mm, title) {
  const q = mm + 2 * look.rim;
  const p = q + SMALL_GAP;
  const w = 3 * p;
  const around = look.rim ? look.light : BODY[face];
  let out = text(x, y - 7, title, 3, 'font-weight="bold"') + text(x, y - 3.4, `↑ ${COLOR_NAMES[UP_SIDE[face]]}の面の側${look.rim ? `・ふち ${look.rim}mm ごと切る` : ""}`, 2.5);
  out += `<rect x="${x}" y="${y}" width="${w}" height="${w}" fill="${around}"${/^#fff/i.test(around) ? ' stroke="#ccc" stroke-width="0.1"' : ""}/>`;
  let marks = "";
  for (let i = 0; i < 3; i++) {
    for (const e of [i * p + SMALL_GAP / 2, i * p + SMALL_GAP / 2 + q]) {
      marks += `<line x1="${x + e}" y1="${y - 2.4}" x2="${x + e}" y2="${y - 0.5}"/><line x1="${x + e}" y1="${y + w + 0.5}" x2="${x + e}" y2="${y + w + 2.4}"/>`;
      marks += `<line x1="${x - 2.4}" y1="${y + e}" x2="${x - 0.5}" y2="${y + e}"/><line x1="${x + w + 0.5}" y1="${y + e}" x2="${x + w + 2.4}" y2="${y + e}"/>`;
    }
  }
  out += `<g stroke="#555" stroke-width="0.12">${marks}</g>`;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += smallMarker(CODES_U54[face * 9 + r * 3 + c], look.light, x + c * p + SMALL_GAP / 2 + look.rim, y + r * p + SMALL_GAP / 2 + look.rim, mm);
  return out;
}

// 印刷の大きさの確かめ: 100mm の目盛りと、カードの枠
function ruler(x, y) {
  let d = `M${x} ${y}h100`;
  let nums = "";
  for (let i = 0; i <= 100; i++) {
    d += `M${x + i} ${y}v${-(i % 10 === 0 ? 4 : i % 5 === 0 ? 2.8 : 1.6)}`;
    if (i % 10 === 0) nums += text(x + i, y + 3.4, String(i), 2.4, 'text-anchor="middle"');
  }
  return `<path d="${d}" stroke="#222" stroke-width="0.15" fill="none"/>${nums}`;
}
const PRINT_NOTE = "印刷は「実際のサイズ（100%）」で。「用紙に合わせる」にしない。下の線が 100mm ちょうどなら合っています。";

const smallNote = (mm) => (mm < 9 ? "速く回した所は読めないかも" : mm < 11 ? "速い所は今より読みにくい" : "読みやすさは今に近い");
const areaOf = (mm) => `面積は今の ${Math.round((100 * mm * mm) / (NOW_MM * NOW_MM))}%`;

// 本体の色の板の上に置いた見本（9 マス。面 color・マス番号）
const SAMPLE = [[2, 2], [0, 1], [3, 8], [5, 7], [2, 4], [4, 3], [1, 6], [5, 1], [0, 5]];
function sampleFace(x, y, mm, looks) {
  let out = `<rect x="${x}" y="${y}" width="57" height="57" rx="1.5" fill="#141414"/>`;
  SAMPLE.forEach(([f, idx], n) => {
    const cx = x + (n % 3) * 19;
    const cy = y + Math.floor(n / 3) * 19;
    out += `<rect x="${cx + 0.25}" y="${cy + 0.25}" width="18.5" height="18.5" rx="1.6" fill="${BODY[f]}"/>`;
    if (mm === null) return void (out += drawSticker(CODES_U54[f * 9 + idx], COLORS[f], cx + 1.5, cy + 1.5, STICKER_MM));
    const { light, rim } = looks[f];
    const o = (19 - mm) / 2;
    if (rim) out += `<rect x="${cx + o - rim}" y="${cy + o - rim}" width="${mm + 2 * rim}" height="${mm + 2 * rim}" fill="${light}"/>`;
    out += smallMarker(CODES_U54[f * 9 + idx], light, cx + o, cy + o, mm);
  });
  return out;
}

function smallOverview(mms, looks) {
  let out = text(12, 14, "小さいシールの見本（実物の大きさ・54 種類）", 5, 'font-weight="bold"');
  out += text(12, 20.5, "黒い枠の外に余白はなく、まわりはキューブ本体の色です。まず普通の紙に刷って、離して見くらべてください。", 2.9);
  out += text(12, 25.3, PRINT_NOTE, 2.9);
  const items = [null, ...mms];
  items.slice(0, 6).forEach((mm, i) => {
    const x = 12 + (i % 3) * 63.5;
    const y = 36 + Math.floor(i / 3) * 71;
    out += text(x, y - 2, mm === null ? "今のシール（黒い枠 13.4mm）" : `${mm}mm`, 3.4, 'font-weight="bold"');
    out += text(x, y + 61, mm === null ? "" : `${areaOf(mm)}・${smallNote(mm)}`, 2.6);
    out += sampleFace(x, y, mm, looks);
  });
  let y = 184;
  out += text(12, y, "貼り方", 3.8, 'font-weight="bold"');
  [
    "・使う大きさのページを、つや消しのシール用紙に刷ります（1 ページで 1 個ぶん。青は 3 通りから 1 つ選ぶ）。",
    "・短い線どうしを定規で結んで切ります。ふちのないシールは黒い枠のぎりぎりで切ります。",
    "　外側に少しずれても、本体の色が細く残るだけで読めます。黒い枠は切り落とさないでください。",
    "・貼る場所と向きは、今のシールと同じです。揃えて緑を手前・白を上にし、ブロックの並びのまま、マスの真ん中に貼ります。",
    "　切ると向きが分からなくなるので、1 枚ずつ切り離しながら貼るのがおすすめです。",
    "・アプリの 設定 → 開発・試し用 →「シールの大きさ」を、貼った大きさに変えます。今のシールに戻したら設定も戻します。",
    "・小さいほど、離れたときと速く回したときに読めなくなります（7.7mm・6.7mm は試し）。青は案 1 か案 2 がおすすめです。",
  ].forEach((t, i) => (out += text(12, y + 6 + i * 5, t, 2.7)));
  y = 232;
  // 貼る場所と向きの展開図
  const s = 5.4;
  const at = { 0: [1, 0], 4: [0, 1], 2: [1, 1], 1: [2, 1], 5: [3, 1], 3: [1, 2] };
  for (const [k, [cx, cy]] of Object.entries(at)) {
    const f = Number(k);
    const x0 = 128 + cx * (3 * s + 1.4);
    const y0 = y + cy * (3 * s + 1.4);
    out += `<rect x="${x0}" y="${y0}" width="${3 * s}" height="${3 * s}" fill="${BODY[f]}" stroke="#bbb" stroke-width="0.1"/>`;
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        const m = 0.8;
        if (looks[f].rim) out += `<rect x="${x0 + c * s + m - 0.35}" y="${y0 + r * s + m - 0.35}" width="${s - 2 * m + 0.7}" height="${s - 2 * m + 0.7}" fill="${looks[f].light}"/>`;
        out += smallMarker(CODES_U54[f * 9 + r * 3 + c], looks[f].light, x0 + c * s + m, y0 + r * s + m, s - 2 * m);
      }
  }
  out += text(163, y + 8, "展開図（緑が手前・白が上）", 2.6);
  out += text(12, y + 2, "大きさの確かめ", 3.8, 'font-weight="bold"') + ruler(12, y + 11);
  out += text(12, y + 20, "この線がちょうど 100mm になっていれば、正しい大きさで刷れています。", 2.7);
  out += text(12, y + 25, "色は写真から測ったキューブ本体の色です。プリンターによって少しずれます。", 2.7);
  return out;
}

function smallPage(mm, looks) {
  let out = text(14, 13, `小さいシール ${mm}mm（黒い枠の外側の一辺）  54 枚 ＋ 青の別案`, 4.6, 'font-weight="bold"');
  out += text(14, 18.8, `${areaOf(mm)}。アプリの「シールの大きさ」を ${mm}mm に。${smallNote(mm)}（見込み）。`, 2.8);
  out += text(14, 23.4, "短い線どうしを結んで 1 枚ずつ切り、ブロックの並びのまま、上を「↑」の面の側に向けて貼ります。青は 3 通りから 1 つ選びます。", 2.8);
  const blocks = [0, 1, 2, 3, 4, 5].map((f) => ({ f, look: looks[f], title: `${COLOR_NAMES[f]}の面` }));
  blocks[5].title = "青の面（案 1）";
  BLUES.filter((b) => b.light !== looks[5].light || b.rim !== looks[5].rim)
    .slice(0, 2)
    .forEach((look, i) => blocks.push({ f: 5, look, title: `青の面（案 ${i + 2}）${look.name}` }));
  const cell = Math.max(...blocks.map((b) => 3 * (mm + 2 * b.look.rim + SMALL_GAP)));
  // 案の名前がとなりにかからない幅にする
  const colW = Math.max(cell + 9, 62);
  blocks.forEach((b, i) => (out += smallBlock(b.f, b.look, 14 + (i % 3) * colW, 38 + Math.floor(i / 3) * (cell + 17), mm, b.title)));
  out += text(14, 268, PRINT_NOTE, 2.8) + ruler(14, 278);
  return out;
}

// ---- 6 色ともふちごと切る 1 ページ（すぐ使う用。2 組目は予備） ----
export const RIM_MM = 6.7;
const RIM = 0.8;
const BLEED = 1; // ブロックの外側へ塗り足す幅（外に切りずれても白い紙が出ない）
// 枠なし（模様だけ）の符号（src/aruco/codes.ts の BARE54_CODES と同じ。tests/smallSticker.test.ts で照合）
export const CODES_BARE = [
  [238, 113, 170, 340, 206, 277, 238, 426, 118],
  [118, 149, 220, 284, 343, 171, 173, 85, 433],
  [227, 277, 398, 149, 106, 426, 209, 171, 344],
  [368, 374, 83, 27, 86, 437, 344, 462, 341],
  [362, 366, 368, 432, 31, 203, 368, 135, 83],
  [500, 27, 311, 221, 92, 47, 500, 27, 473],
].flat();
// 54 枚とも、回しても違う形の符号（向きを気にせず貼る用）
export const CODES_ALL54 = [
  [107, 374, 31, 437, 349, 432, 372, 387, 238],
  [344, 345, 235, 341, 340, 113, 198, 304, 473],
  [339, 112, 433, 86, 63, 106, 273, 425, 19],
  [419, 142, 424, 360, 161, 489, 354, 82, 170],
  [285, 92, 368, 398, 78, 233, 426, 168, 232],
  [366, 81, 429, 417, 55, 105, 134, 459, 386],
].flat();
// 枠なしの模様（左上が x, y・一辺 mm）: 暗いマスだけを刷る。青は本体が暗いので、暗いマスを白で刷る
function bareMarker(id, x, y, mm, codes = CODES_BARE) {
  const code = codes[id];
  const c = mm / 3;
  let d = "";
  for (let r = 0; r < 3; r++)
    for (let col = 0; col < 3; col++) {
      if ((code >> (r * 3 + col)) & 1) continue;
      const w = c + (col < 2 && !((code >> (r * 3 + col + 1)) & 1) ? 0.05 : 0);
      const h = c + (r < 2 && !((code >> ((r + 1) * 3 + col)) & 1) ? 0.05 : 0);
      d += `M${(x + col * c).toFixed(3)} ${(y + r * c).toFixed(3)}h${w.toFixed(3)}v${h.toFixed(3)}h${(-w).toFixed(3)}z`;
    }
  return `<path d="${d}" fill="${id >= 45 ? WHITE : DARK}"/>`;
}
// 1 面ぶん（9 枚）。となりとふちどうしがくっついているので、線は縦横 4 本ずつ
function rimBlock(face, light, x, y, title) {
  const p = RIM_MM + 2 * RIM;
  const w = 3 * p;
  let out = text(x, y - 8.6, title, 3, 'font-weight="bold"') + text(x, y - 5.1, `↑ ${COLOR_NAMES[UP_SIDE[face]]}の面の側`, 2.5);
  out += `<rect x="${x - BLEED}" y="${y - BLEED}" width="${w + 2 * BLEED}" height="${w + 2 * BLEED}" fill="${light}"${face === 0 ? ' stroke="#ccc" stroke-width="0.1"' : ""}/>`;
  let marks = "";
  const [a, b] = [BLEED + 0.4, BLEED + 3];
  for (let i = 0; i <= 3; i++) {
    const e = i * p;
    marks += `<path d="M${x + e} ${y - b}V${y - a}M${x + e} ${y + w + a}V${y + w + b}M${x - b} ${y + e}H${x - a}M${x + w + a} ${y + e}H${x + w + b}"/>`;
  }
  out += `<g stroke="#333" stroke-width="0.12" fill="none">${marks}</g>`;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out += smallMarker(CODES_U54[face * 9 + r * 3 + c], light, x + c * p + RIM, y + r * p + RIM, RIM_MM);
  return out;
}
const rimSet = (y0, name) => {
  let out = text(16, y0 + 1, name, 3.6, 'font-weight="bold"');
  for (let f = 0; f < 6; f++) out += rimBlock(f, f === 5 ? BRIGHT_BLUE : BODY[f], 20 + (f % 3) * 62, y0 + 14 + Math.floor(f / 3) * 47, `${COLOR_NAMES[f]}の面`);
  return out;
};
function rimPage() {
  let out = text(16, 13, `小さいシール ${RIM_MM}mm・6 色ともふちごと切る`, 4.8, 'font-weight="bold"');
  [
    `1 枚は ${(RIM_MM + 2 * RIM).toFixed(1)}mm 角（黒い枠 ${RIM_MM}mm + まわりに ${RIM}mm のふち）。アプリの「シールの大きさ」は ${RIM_MM}mm に。`,
    "まわりの短い線どうしを定規で結んで切ります。となりとふちがつながっているので、1 本の線で両側が切れます。",
    "ブロックの並びのまま、上を「↑」の面の側に向けて、マスの真ん中に貼ります。1 組で 1 個ぶん、下の組は予備です。",
  ].forEach((t, i) => (out += text(16, 19.2 + i * 4.7, t, 2.8)));
  for (let set = 0; set < 2; set++) out += rimSet(40 + set * 112, set ? "予備" : "1 組目");
  return out + text(16, 270, PRINT_NOTE, 2.8) + ruler(16, 280);
}
// 枠なし（模様だけ）。1 ページ目はセンターだけ枠あり、2 ページ目は全部枠なし。どちらも 3 組
// 6 面を横 1 列に並べ、紙の端から端までの線 4 本で「段」の帯に分けてから、1 枚ずつ切る（帯のままなら、どの面のどのマスかと上の向きが分かる）
export const BARE_MM = 6.7; // src/aruco/design.ts の BARE_MM と同じ
const STRIP = { x: 17, step: 31.5, bleed: 2, from: 6, to: 204 }; // 左端の面・面と面の間隔・外側の塗り足し・長い線の両端
// free: どの向きに貼ってもよい模様（CODES_ALL54）。向きの印の代わりに、どの段かを書く
function bareSet(y, name, all, free = false) {
  const p = BARE_MM + 2 * RIM;
  const w = 3 * p;
  const { x: x0, step, bleed, from, to } = STRIP;
  const mid = 'text-anchor="middle"';
  let out = text(from, y - 14.5, name, 3.4, 'font-weight="bold"');
  let long = "";
  let short = "";
  for (let i = 0; i <= 3; i++) long += `M${from} ${y + i * p}H${to}`;
  let tone = "";
  let labels = "";
  for (let f = 0; f < 6; f++) {
    const x = x0 + f * step;
    const box = (l, t, a, b, fill, extra = "") => `<rect x="${l}" y="${t}" width="${a}" height="${b}" fill="${fill}" ${extra}/>`;
    labels += text(x + w / 2, y - 9.4, `${COLOR_NAMES[f]}の面`, 3, `${mid} font-weight="bold"`) + text(x + w / 2, y - 6.2, free ? `上の段 = ${COLOR_NAMES[UP_SIDE[f]]}の面の側` : `↑ ${COLOR_NAMES[UP_SIDE[f]]}の面の側`, 2.3, mid);
    out += box(x - bleed, y - bleed, w + 2 * bleed, w + 2 * bleed, BODY[f], f === 0 ? 'stroke="#ccc" stroke-width="0.1"' : "");
    for (let k = 0; k < 9; k++) {
      const [l, t] = [x + (k % 3) * p, y + Math.floor(k / 3) * p];
      if (all || k !== 4) {
        out += bareMarker(f * 9 + k, l + RIM, t + RIM, BARE_MM, free ? CODES_ALL54 : CODES_BARE);
        continue;
      }
      const light = f === 5 ? BRIGHT_BLUE : BODY[f];
      out += box(l, t, p, p, light) + smallMarker(CODES_U54[f * 9 + k], light, l + RIM, t + RIM, BARE_MM);
    }
    // 切る線: 色の中は細く薄く（切った後に残っても目立たない）、白い所は濃く
    let inner = "";
    for (let i = 0; i <= 3; i++) {
      inner += `M${x + i * p} ${y - bleed}v${w + 2 * bleed}M${x - bleed} ${y + i * p}h${w + 2 * bleed}`;
      short += `M${x + i * p} ${y - bleed - 3}v3M${x + i * p} ${y + w + bleed}v3`;
    }
    tone += `<path d="${inner}" stroke="${f === 1 || f === 5 ? "#fff" : "#000"}" stroke-opacity="0.55" stroke-width="0.1" fill="none"/>`;
    // 帯に切った後も分かるように、面の左に色と上の向き
    for (let r = 0; r < 3; r++) labels += text(x - 3.3, y + r * p + 3.8, COLOR_NAMES[f], 2.2, `${mid} font-weight="bold"`) + (free ? text(x - 3.3, y + r * p + 6.6, "上中下"[r], 2.2, mid) : text(x - 3.3, y + r * p + 6.8, "↑", 2.6, mid));
  }
  ["上", "中", "下"].forEach((t, r) => (labels += text(from + 2, y + r * p + 5.4, t, 3, `${mid} font-weight="bold"`)));
  return `<path d="${long}" stroke="#222" stroke-width="0.18" fill="none"/>${out}${tone}<path d="${short}" stroke="#222" stroke-width="0.18" fill="none"/>${labels}`;
}
function barePage(all) {
  let out = text(STRIP.from, 13, `枠なしのシール ${BARE_MM}mm${all ? "" : "（センターだけ枠あり）"}`, 4.8, 'font-weight="bold"');
  [
    "1. 横の長い線 4 本を切って、3 本の帯にする　　2. 帯を縦の線で 1 枚ずつ切りながら、「↑」を上にして貼る",
    `アプリの「シールの大きさ」は「${BARE_MM}mm・${all ? "枠なし" : "枠はセンターだけ"}」。1 組で 1 個ぶん。1 組は切らずに残すと、貼る場所の見本になります。`,
  ].forEach((t, i) => (out += text(STRIP.from, 19.4 + i * 4.8, t, 2.9)));
  for (let set = 0; set < 3; set++) out += bareSet(52 + set * 70, `${set + 1} 組目`, all);
  return out + text(16, 270, PRINT_NOTE, 2.8) + ruler(16, 280);
}

// 54 枚とも違う模様（全部枠なし）。向きは自由で、マスだけ守る
function all54Page() {
  let out = text(STRIP.from, 13, `枠なしのシール ${BARE_MM}mm【54 枚ぜんぶ違う模様】`, 4.8, 'font-weight="bold"');
  [
    "1. 横の長い線 4 本を切って、3 本の帯にする　　2. 帯を縦の線で 1 枚ずつ切りながら、そのマスに貼る",
    "向きは自由（横向き・さかさまも OK）。どのマスに貼るかだけ守ります。前の模様のシールとは混ぜられません。",
    "1 組で 1 個ぶん。1 組は切らずに残すと、貼る場所の見本になります。",
  ].forEach((t, i) => (out += text(STRIP.from, 19.4 + i * 4.8, t, 2.9)));
  for (let set = 0; set < 3; set++) out += bareSet(54 + set * 70, `${set + 1} 組目【ぜんぶ違う模様】`, true, true);
  return out + text(16, 270, PRINT_NOTE, 2.8) + ruler(16, 280);
}

// 印刷の色見本: プリンターで色がずれるので、番号つきで刷って本体に当て、いちばん近い番号の色でシールを刷り直す。
// 帯の上の端（1〜8）と下の端（9〜16）が見本。1 は今の BODY。白は 1 が紙のまま・2 が今の色
const TRY = [
  ["none", "#fffff6", "#ffffee", "#fffdeb", "#fcfaf0", "#f8f8f4", "#fafafa", "#f5f5ee"],
  [BODY[1], "#aa1414", "#d71e19", "#eb190f", "#ff0000", "#ff2319", "#ff3c32", "#ff554b", "#b42d00", "#c83200", "#dc2d00", "#f02800", "#ff2d00", "#ff4114", "#ff501e", "#ff6432"],
  [BODY[2], "#00b43c", "#00d750", "#00eb5a", "#00ff64", "#28ff6e", "#50ff82", "#78ff96", "#00c800", "#00e100", "#00ff00", "#32ff00", "#50ff28", "#6eff50", "#8cff64", "#3cdc00"],
  [BODY[3], "#f0f000", "#fff500", "#ffe800", "#ffdc00", "#ffff32", "#ffff5a", "#ffff82", "#f5ff00", "#ebff00", "#e1ff00", "#f0ff28", "#e6ff3c", "#fff828", "#ffee28", "#ffe128"],
  [BODY[4], "#ff8200", "#ff9600", "#ffa000", "#ffaa00", "#ffb400", "#ff9b28", "#ffaa46", "#ff7800", "#ff6e00", "#ff6400", "#ff5500", "#ff641e", "#ff731e", "#ff7d32", "#ff8c3c"],
  [BODY[5], "#004691", "#004ba5", "#0050b9", "#0055cd", "#005ae1", "#005fff", "#003cc8", "#005a96", "#0064aa", "#006ebe", "#0078d2", "#0082e6", "#008cff", "#0078b4", "#1e78c8"],
];
function chartPage() {
  const x0 = 18, w = 22.5, h = 11, mid = 'text-anchor="middle"', bleed = 1.5;
  let out = text(8, 14, "色見本（本体のマスに当てて、いちばん近い番号を選ぶ）", 5, 'font-weight="bold"');
  [
    "1. シールと同じ紙・同じ設定で刷って、少し乾かす　　2. 細い横の線で切って、6 本の帯にする",
    "3. 帯の端をマスに当てて、色ごとにいちばん近い番号を 1 つ選ぶ（例: 赤 5・緑 11）。いつも解く部屋の明かりで見る。",
    "ぴったりがなければ「緑 11 と 12 の間」「緑 11 だけどもっと明るく」のように教えてください。",
  ].forEach((t, i) => (out += text(8, 21 + i * 5, t, 3)));
  let y = 40;
  TRY.forEach((colors, f) => {
    const two = colors.length > 8, tall = two ? 35 : 19;
    out += text(12, y + tall / 2 + 2, COLOR_NAMES[f], 6, `${mid} font-weight="bold"`);
    colors.forEach((c, i) => {
      const x = x0 + (i % 8) * w, low = i >= 8;
      const at = low ? y + tall - h : y - bleed;
      if (c !== "none") out += `<rect x="${x}" y="${at}" width="${w}" height="${h + bleed}" fill="${c}"/>`;
      out += text(x + w / 2, low ? y + tall - h - 1.6 : y + h + 3.9, `${two ? (low ? "▼ " : "▲ ") : ""}${i + 1}${f && i === 0 ? "（今）" : f === 0 && i < 2 ? ["（紙）", "（今）"][i] : ""}`, 3.6, mid);
    });
    for (const line of [y, y + tall]) out += `<line x1="6" y1="${line}" x2="204" y2="${line}" stroke="#777" stroke-width="0.12"/>`;
    y += tall + 5;
  });
  return out + text(8, y + 6, "大きさは合わせなくてよい（縮んで刷れても大丈夫）", 2.8);
}

function page(content) {
  return `<section><svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297">${content}</svg></section>`;
}

export function html(scheme = "aruco12", args = []) {
  const small = scheme === "small" ? smallArgs(args) : null;
  const pages = small
    ? [smallOverview(small.mm, small.looks), ...small.mm.map((mm) => smallPage(mm, small.looks))]
    :
    scheme === "designs"
      ? [designsOverview(), ...DESIGNS.map(designPage)]
      : scheme === "small-rim"
        ? [rimPage()]
      : scheme === "small-bare"
        ? [barePage(false), barePage(true)]
      : scheme === "small-all54"
        ? [all54Page()]
      : scheme === "color-chart"
        ? [chartPage()]
      : scheme === "unique54"
        ? [uniquePage(STICKER_MM, 2), uniquePage(15, 2), uniqueGuide()]
        : [stickerPage(18, 2), stickerPage(15, 2), testPage()];
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 0 }
html, body { margin: 0 }
section { width: 210mm; height: 297mm; page-break-after: always; overflow: hidden }
section:last-child { page-break-after: auto }
svg { display: block; font-family: "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", sans-serif; fill: #222 }
</style></head><body>${pages.map(page).join("")}</body></html>`;
}

export const OUT = {
  aruco12: "docs/stickers/cubevision_aruco12_stickers.pdf",
  unique54: "docs/stickers/cubevision_unique54_stickers.pdf",
  designs: "docs/stickers/cubevision_unique54_designs.pdf",
  small: "docs/stickers/cubevision_small_stickers.pdf",
  "small-rim": "docs/stickers/cubevision_small_67_rim.pdf",
  "small-bare": "docs/stickers/cubevision_small_bare.pdf",
  "small-all54": "docs/stickers/cubevision_small_all54.pdf",
  "color-chart": "docs/stickers/cubevision_color_chart.pdf",
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
  const [only, to] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const schemes = only ? [only] : ["unique54", "aruco12", "designs", "small", "small-rim", "small-bare", "small-all54", "color-chart"];
  const CHROME = process.env.CHROME_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
  const browser = await chromium.launch({ executablePath: CHROME });
  for (const scheme of schemes) {
    const out = resolve((schemes.length === 1 && to) || OUT[scheme]);
    mkdirSync(dirname(out), { recursive: true });
    const p = await browser.newPage();
    await p.setContent(html(scheme, flags));
    await p.pdf({ path: out, format: "A4", printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    await p.close();
    console.log(out);
  }
  await browser.close();
}
