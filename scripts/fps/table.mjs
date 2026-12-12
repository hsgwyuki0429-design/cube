#!/usr/bin/env node
// sweep.mjs の結果を fps ごとの表にする: node scripts/fps/table.mjs 結果.jsonl …
//   実機（real）: 正解の代わりは本体の答え（書き出しの analysis。間引かない全フレームで解いたもの）。ふつうの動画は `all` の行
//   合成（synth）: 正解は描いた手順と時刻
import { readFileSync } from "node:fs";

const rows = process.argv.slice(2).flatMap((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const edit = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
// 同じ軸（U・D／R・L／F・B）の手が続く所は順番を入れ替えても同じ状態なので、並べ替えてから比べる（ほぼ同時に回した反対の面の順番の違いを数えない）
const AXIS = { U: 0, D: 0, R: 1, L: 1, F: 2, B: 2 };
const canon = (ms) => {
  const out = [];
  for (let i = 0; i < ms.length; ) {
    let j = i;
    while (j < ms.length && AXIS[ms[j][0]] === AXIS[ms[i][0]]) j++;
    out.push(...ms.slice(i, j).sort());
    i = j;
  }
  return out;
};
const med = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const f0 = (x) => (x === null || x === undefined ? "-" : Math.round(x).toString());
const f1 = (x) => (x === null || x === undefined ? "-" : x.toFixed(1));

const real = rows.filter((r) => r.file);
if (real.length) {
  // ふつうの動画は全フレーム（refineFps なし・refineEvery 1）の行を正解の代わりに
  const ref = new Map();
  for (const r of real) if (!r.appMovesList && !r.refineFps && (r.refineEvery ?? 1) === 1) ref.set(r.file, { list: r.movesList, start: r.start, end: r.end });
  const key = (r) => (r.refineFps ? `${r.refineFps}` : (r.refineEvery ?? 1) > 1 ? `1/${r.refineEvery}` : "all");
  const groups = new Map();
  console.log("## 実機・動画（1 本ごと）\n\n| 本 | fps | 完成 | 手（推定） | 本体の答えとの差（手） | 開始・終了のずれ ms | 深い | 処理したフレーム | 待ち（Node 秒: 読む + 解く） | 1 フレーム ms |\n|---|---|---|---|---|---|---|---|---|---|");
  for (const r of real) {
    const t = r.appMovesList ? { list: r.appMovesList, start: r.appStart, end: r.appEnd } : ref.get(r.file);
    const d = t?.list && r.movesList ? edit(canon(t.list.map((m) => m.m)), canon(r.movesList.map((m) => m.m))) : null;
    const ds = t && r.start != null && t.start != null ? r.start - t.start : null;
    const de = t && r.end != null && t.end != null ? r.end - t.end : null;
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ r, d, ds, de });
    console.log(`| ${r.file.split("/").pop().replace(/^cubevision-\d+-/, "").replace(/\.(mp4|mov)$/i, "")} | ${k} | ${r.solved ? "○" : "×"} | ${r.moves}（${r.inferred}） | ${d ?? "-"} | ${f0(ds)}・${f0(de)}${r.startUncertain || r.endUncertain ? "（不確か）" : ""} | ${r.deepUsed ? "○" : ""} | ${r.refined} | ${f1((r.readMs + r.solveMs) / 1000)}（${f1(r.readMs / 1000)} + ${f1(r.solveMs / 1000)}） | ${f1(r.recog?.med)} |`);
  }
  console.log("\n## 実機・動画（fps ごと）\n\n| fps | 本 | 完成 | 推定の手（計） | 本体の答えと同じ手順 | 差の手（計） | 端のずれ 50ms 超 | 深い解き直し | 処理したフレーム（中央） | 待ち Node 秒（中央・最大） |\n|---|---|---|---|---|---|---|---|---|---|");
  for (const [k, g] of groups)
    console.log(`| ${k} | ${g.length} | ${g.filter((x) => x.r.solved).length} | ${g.reduce((a, x) => a + x.r.inferred, 0)} | ${g.filter((x) => x.d === 0).length} | ${g.reduce((a, x) => a + (x.d ?? 0), 0)} | ${g.filter((x) => Math.abs(x.ds ?? 0) > 50 || Math.abs(x.de ?? 0) > 50).length} | ${g.filter((x) => x.r.deepUsed).length} | ${f0(med(g.map((x) => x.r.refined)))} | ${f1(med(g.map((x) => (x.r.readMs + x.r.solveMs) / 1000)))}・${f1(Math.max(...g.map((x) => (x.r.readMs + x.r.solveMs) / 1000)))} |`);
}

const syn = rows.filter((r) => r.kind && r.camFps);
if (syn.length) {
  console.log("\n## 合成（fps ごと。正解は描いた手順と時刻）\n\n| fps | 速さ | 本 | 精密解析: 正しい手順 | 推定の手（計） | 開始・終了の誤差 ms（絶対値の平均） | 端の不確か | 1 フレーム ms | 処理したフレーム（平均） | 解く ms（平均） | ライブ: 正しい手順 | ライブ 3D の一致 | ライブ 1 フレーム ms |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  const ks = [...new Set(syn.map((r) => `${r.camFps}|${r.speed}`))].sort((a, b) => Number(a.split("|")[0]) - Number(b.split("|")[0]));
  for (const k of ks) {
    const [fps, speed] = k.split("|");
    const rf = syn.filter((r) => `${r.camFps}|${r.speed}` === k && r.kind === "refine");
    const lv = syn.filter((r) => `${r.camFps}|${r.speed}` === k && r.kind === "live");
    console.log(`| ${fps} | ${speed} | ${rf.length} | ${rf.filter((r) => r.ok).length} | ${rf.reduce((a, r) => a + r.inferred, 0)} | ${f0(avg(rf.filter((r) => r.startErr != null).map((r) => Math.abs(r.startErr))))}・${f0(avg(rf.filter((r) => r.endErr != null).map((r) => Math.abs(r.endErr))))} | ${rf.filter((r) => r.startUncertain || r.endUncertain).length} | ${f1(avg(rf.map((r) => r.ms)))} | ${f0(avg(rf.map((r) => r.processed)))} | ${f0(avg(rf.map((r) => r.resultMs)))} | ${lv.filter((r) => r.ok).length}/${lv.length} | ${lv.length ? `${Math.round(avg(lv.map((r) => r.match)) * 100)}%` : "-"} | ${f1(avg(lv.map((r) => r.ms)))} |`);
  }
}
