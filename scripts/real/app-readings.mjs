// 実機の書き出し（開発用の「書き出す」でまとめたファイル）から、アプリが実際に処理したフレームの読み（中のライブの記録）と
// アプリの精密解析の結果を、timerEdges の形（read-<番号>-app.json・ref-<番号>.json）で書き出し、TE_SETS を出す。
// 停止の判定を、アプリと同じフレームで通し直すため（docs/history.md の「止めた瞬間のタイムのずれと 1 面での早すぎる停止」）。
//   node scripts/real/app-readings.mjs 書き出しのフォルダ 出力のフォルダ
//   → TE_DIR=出力のフォルダ TE_SETS=（出した行） npx vitest run -c vitest.debug.config.ts tests/debug/timerEdges.debug.test.ts --silent=false
// インスペクションの始まりは録画の始まり（pair.recFrom）、始まりの状態は精密解析の入力の状態（スクランブルの状態）
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { LIVE_LOG_UUID, readRecordingMeta, readUuidBox } from "../../src/vision/mp4Mux.ts";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
  console.error("使い方: node scripts/real/app-readings.mjs 書き出しのフォルダ 出力のフォルダ");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const sets = [];
for (const f of readdirSync(dir).filter((x) => /^cubevision-.*\.mp4$/.test(x)).sort()) {
  const name = f.split("-")[2];
  const buf = readFileSync(`${dir}/${f}`);
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const meta = readRecordingMeta(u8);
  const body = readUuidBox(u8, LIVE_LOG_UUID);
  if (!meta?.pair || !body || !meta.analysis?.result) {
    console.error(`${f}: まとめた書き出しではない（ライブの記録・組の印・解析の結果がない）`);
    continue;
  }
  const log = JSON.parse((body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : Buffer.from(body)).toString("utf8"));
  const from = meta.pair.recFrom;
  const readings = [];
  for (const seg of log.log?.segments ?? log.segments)
    for (const r of seg.readings) {
      if (r.t < from) continue;
      const { out: _o, procMs: _p, helper: _h, ...rest } = r;
      readings.push(rest);
    }
  readings.sort((a, b) => a.t - b.t);
  writeFileSync(`${out}/read-${name}-app.json`, JSON.stringify({ start: Array.from(meta.analysis.input.state), readings }));
  writeFileSync(`${out}/ref-${name}.json`, JSON.stringify(meta.analysis.result));
  sets.push(`${name}:app:${from / 1000}`);
}
console.log(sets.join(","));
