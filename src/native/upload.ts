// ネイティブ版だけ: 開発用の書き出しを iPhone からワンタップで GitHub のリリースに送る（native/highfps の UploadPlugin.swift・docs/native.md の「ワンタップで送る」）。
// 鍵はリポジトリ 1 つの Contents（読み書き）だけを許した細かい権限のトークン。端末のキーチェーンに入れ、JS には送るときだけ読む。
// 送り先（リポジトリ・リリースのタグ）は端末に覚える。リリースがなければ作る（下書きではない pre-release）。同じ名前があれば末尾に番号を足す。
// 大きなファイル（240fps の録画）は WebView を通さず、ファイルのまま Swift の URLSession で送る
import { registerPlugin } from "@capacitor/core";
import { isNative } from "./highFps";

interface UploadPlugin {
  secretSet(o: { key: string; value?: string }): Promise<void>;
  secretGet(o: { key: string }): Promise<{ value?: string }>;
  fileAppend(o: { name: string; base64: string; reset?: boolean }): Promise<{ path: string }>;
  request(o: { url: string; token: string; method?: string; body?: string }): Promise<{ status: number; body: string }>;
  upload(o: { url: string; token: string; path: string; contentType?: string }): Promise<{ status: number; body: string }>;
}
const Upload = registerPlugin<UploadPlugin>("Upload");

const TOKEN_KEY = "github-token";
const TARGET_KEY = "cv-upload-target";
export const DEFAULT_TARGET = { repo: "hsgwyuki0429-design/cube", tag: "uploads" };

export interface UploadTarget {
  repo: string;
  tag: string;
}

export const uploadAvailable = () => isNative();

export function uploadTarget(): UploadTarget {
  try {
    const j = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "null");
    if (j && typeof j.repo === "string" && typeof j.tag === "string") return j;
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

/** files をリリースに送る。送ったファイルの URL を返す（だめなら例外: 文はそのまま画面に出す） */
export async function uploadFiles(files: UploadFile[], progress?: (s: string) => void): Promise<string[]> {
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
  const rel = JSON.parse(r.body) as { id: number; html_url: string; assets?: { name: string }[] };
  const taken = new Set((rel.assets ?? []).map((a) => a.name));
  const out: string[] = [];
  for (const [k, f] of files.entries()) {
    let name = safeName(f.name);
    for (let n = 2; taken.has(name); n++) name = safeName(f.name).replace(/(\.[^.]+)?$/, `-${n}$1`);
    taken.add(name);
    const path = "path" in f ? f.path : await blobToFile(name, f.blob, (s) => progress?.(`${k + 1}/${files.length} ${s}`));
    progress?.(`${k + 1}/${files.length} 送っています…`);
    const u = await Upload.upload({ url: `https://uploads.github.com/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, token, path, contentType: f.type });
    if (u.status < 200 || u.status >= 300) throw new Error(`${name} を送れません（${u.status}: ${u.body.slice(0, 160)}）`);
    out.push((JSON.parse(u.body) as { browser_download_url: string }).browser_download_url);
  }
  return out;
}
