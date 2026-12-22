// 動いているアプリの版: ビルドのときに vite.config.ts が埋める（番号は iOS のワークフローの実行番号。Web 版にはない）。
// 設定のいちばん下に出し、書き出しにも入れる（どの ipa で撮ったか分かるように）
declare const __BUILD__: BuildInfo | undefined;

export interface BuildInfo {
  number: number | null; // iOS の版の番号（リリース ios-latest の名前・ファイル名・iOS の「1.0.番号」と同じ）
  sha: string; // コミット（7 文字）
  date: string; // 作った日時（ISO）
}

export const BUILD: BuildInfo = typeof __BUILD__ === "undefined" ? { number: null, sha: "", date: "" } : __BUILD__;

export const RELEASE_URL = "https://github.com/hsgwyuki0429-design/cube/releases/tag/ios-latest";
const RELEASE_API = "https://api.github.com/repos/hsgwyuki0429-design/cube/releases/tags/ios-latest";

export function buildLabel(b: BuildInfo = BUILD): string {
  const d = new Date(b.date);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const at = Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  return [b.number ? `版 ${b.number}` : "Web 版", at, b.sha].filter(Boolean).join("・");
}

// リリースの名前「iOS 版 62（12/22 16:30）」の番号（scripts/ios-release.mjs が付ける）
export function releaseNumber(name: unknown): number | null {
  const m = /版 (\d+)/.exec(typeof name === "string" ? name : "");
  return m ? Number(m[1]) : null;
}

export async function latestNumber(): Promise<number | null> {
  try {
    const r = await fetch(RELEASE_API, { cache: "no-store" });
    return r.ok ? releaseNumber(((await r.json()) as { name?: unknown }).name) : null;
  } catch {
    return null;
  }
}
