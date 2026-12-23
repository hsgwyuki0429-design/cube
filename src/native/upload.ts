// ネイティブ版だけ: 開発用の書き出しを iPhone からワンタップで GitHub のリリースに送る（native/highfps の UploadPlugin.swift・docs/native.md の「ワンタップで送る」）。
// 鍵はリポジトリ 1 つの Contents（読み書き）だけを許した細かい権限のトークン。端末のキーチェーンに入れ、JS には送るときだけ読む。
// 送り先（リポジトリ・リリースのタグ）は端末に覚える。リリースがなければ作る（下書きではない pre-release）。同じ名前（ソルブの日時が入る）がもう上がっていれば送らない。
// 大きなファイル（240fps の録画）は WebView を通さず、ファイルのまま Swift の URLSession で送る
import { registerPlugin } from "@capacitor/core";
import { isNative } from "./highFps";

interface UploadPlugin {
  secretSet(o: { key: string; value?: string }): Promise<void>;
  secretGet(o: { key: string }): Promise<{ value?: string }>;
  fileAppend(o: { name: string; base64: string; reset?: boolean }): Promise<{ path: string }>;
  request(o: { url: string; token: string; method?: string; body?: string }): Promise<{ status: number; body: string }>;
  upload(o: { url: string; token: string; path: string; contentType?: string; wifiOnly?: boolean }): Promise<{ status: number; body: string }>;
}
const Upload = registerPlugin<UploadPlugin>("Upload");

const TOKEN_KEY = "github-token";
const TARGET_KEY = "cv-upload-target";
export const DEFAULT_TARGET = { repo: "hsgwyuki0429-design/cube-videos", tag: "uploads" }; // 動画用の非公開のリポジトリ
const OLD_REPO = "hsgwyuki0429-design/cube"; // 2026-12-23 までの送り先（公開）。端末に残っていたら新しい方に替える

export interface UploadTarget {
  repo: string;
  tag: string;
}

export const uploadAvailable = () => isNative();

export function uploadTarget(): UploadTarget {
  try {
    const j = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "null");
    if (j && typeof j.repo === "string" && typeof j.tag === "string") return j.repo === OLD_REPO ? { ...j, repo: DEFAULT_TARGET.repo } : j;
  } catch {}
  return { ...DEFAULT_TARGET };
}
export function setUploadTarget(t: UploadTarget): void {
  try {
    localStorage.setItem(TARGET_KEY, JSON.stringify(t));
  } catch {}
}

export async function hasToken(): Promise<boolean> {
  if (!isNative()) return false;
  return !!(await Upload.secretGet({ key: TOKEN_KEY })).value;
}
export const setToken = (value: string) => Upload.secretSet({ key: TOKEN_KEY, value: value.trim() || undefined });

export type UploadFile = { name: string; type: string } & ({ blob: Blob } | { path: string });

const CHUNK = 3 * 1024 * 1024; // base64 にして橋を渡す 1 回の大きさ

async function blobToFile(name: string, blob: Blob, progress?: (s: string) => void): Promise<string> {
  let path = "";
  for (let off = 0; off < blob.size || off === 0; off += CHUNK) {
    const buf = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    path = (await Upload.fileAppend({ name, base64: btoa(bin), reset: off === 0 })).path;
    progress?.(`用意しています ${Math.min(100, Math.round(((off + buf.length) / Math.max(1, blob.size)) * 100))}%`);
    if (!blob.size) break;
  }
  return path;
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/** 送り先のリポジトリが非公開か（確かめられなければ例外） */
export async function targetIsPrivate(): Promise<boolean> {
  const token = (await Upload.secretGet({ key: TOKEN_KEY })).value;
  if (!token) throw new Error("送り先の鍵がありません（設定 → 送り先）");
  const r = await Upload.request({ url: `https://api.github.com/repos/${uploadTarget().repo}`, token });
  if (r.status !== 200) throw new Error(`送り先のリポジトリを開けません（${r.status}）`);
  return (JSON.parse(r.body) as { private?: boolean }).private === true;
}

/** files をリリースに送る。送ったファイルの URL を返す（だめなら例外: 文はそのまま画面に出す）。wifiOnly: モバイル通信では送らない */
export async function uploadFiles(files: UploadFile[], progress?: (s: string) => void, opts: { wifiOnly?: boolean } = {}): Promise<string[]> {
  const token = (await Upload.secretGet({ key: TOKEN_KEY })).value;
  if (!token) throw new Error("送り先の鍵がありません（設定 → 送り先）");
  const { repo, tag } = uploadTarget();
  const api = `https://api.github.com/repos/${repo}`;
  progress?.("リリースを探しています…");
  let r = await Upload.request({ url: `${api}/releases/tags/${encodeURIComponent(tag)}`, token });
  if (r.status === 404) {
    r = await Upload.request({ url: `${api}/releases`, token, method: "POST", body: JSON.stringify({ tag_name: tag, name: `書き出し（${tag}）`, prerelease: true, body: "CubeVision の開発用の書き出し（iPhone から送ったもの）" }) });
  }
  if (r.status < 200 || r.status >= 300) throw new Error(`リリースを開けません（${r.status}: ${r.body.slice(0, 160)}）`);
  const rel = JSON.parse(r.body) as { id: number; html_url: string; assets?: { id: number; name: string; state: string; browser_download_url: string }[] };
  const out: string[] = [];
  for (const [k, f] of files.entries()) {
    const name = safeName(f.name);
    const old = rel.assets?.find((a) => a.name === name);
    if (old?.state === "uploaded") {
      out.push(old.browser_download_url);
      continue;
    }
    // 途中で切れた残り（starter）があると同じ名前で送れないので消す
    if (old) await Upload.request({ url: `${api}/releases/assets/${old.id}`, token, method: "DELETE" });
    const path = "path" in f ? f.path : await blobToFile(name, f.blob, (s) => progress?.(`${k + 1}/${files.length} ${s}`));
    progress?.(`${k + 1}/${files.length} 送っています…`);
    const u = await Upload.upload({ url: `https://uploads.github.com/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, token, path, contentType: f.type, wifiOnly: opts.wifiOnly });
    if (u.status < 200 || u.status >= 300) throw new Error(`${name} を送れません（${u.status}: ${u.body.slice(0, 160)}）`);
    out.push((JSON.parse(u.body) as { browser_download_url: string }).browser_download_url);
  }
  return out;
}
