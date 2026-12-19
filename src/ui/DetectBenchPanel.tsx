// ネイティブ版だけ: Swift のマーカーの検出（native/detect）を撮ったフレームに通し、1 枚の時間と 1 秒に読めた枚数を測る
// （240fps で全部読めるかの試し: docs/native.md の「Swift で読む」）。4 通りを 8 秒ずつ。結果を文字で出す（コピーして送ってもらう）
import { useState } from "preact/hooks";
import { controller } from "../app/controller";
import { type DetectBenchResult, HighFps } from "../native/highFps";

const CASES = [
  { fps: 240, mode: "live", record: false },
  { fps: 240, mode: "live", record: true },
  { fps: 240, mode: "full", record: false },
  { fps: 120, mode: "live", record: false },
] as const;
const SECONDS = 8;

type Row = { want: (typeof CASES)[number]; r?: DetectBenchResult; error?: string };

const line = ({ want, r, error }: Row) => {
  const head = `${want.fps}fps ${want.mode === "live" ? "マーカーの周りだけ" : "毎回全体"}${want.record ? "・録画あり" : ""}`;
  if (!r) return `${head}: エラー ${error ?? ""}`;
  return (
    `${head}: 撮れた ${r.camera.seconds ? Math.round(r.camera.captured / r.camera.seconds) : 0}fps（${r.camera.width}×${r.camera.height}）・` +
    `読めた ${r.readFps} 枚/秒（読まなかった ${r.skipped}/${r.offered}）・1 枚 ${r.ms.mean}ms（中央 ${r.ms.p50}・90% ${r.ms.p90}・最大 ${r.ms.max}）・` +
    `マーカー ${r.markers} 個・全体 ${Math.round(r.fullRate * 100)}%・縮め ${Math.round(r.shrinkRate * 100)}%・面積 ${Math.round(r.area * 100)}%・熱 ${r.thermal}`
  );
};

export function DetectBenchPanel() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [copied, setCopied] = useState(false);

  const run = async () => {
    const wasOn = controller.store.get().camera === "on";
    if (wasOn) controller.stopCamera();
    setBusy(true);
    setRows([]);
    setCopied(false);
    const out: Row[] = [];
    try {
      for (const [i, c] of CASES.entries()) {
        setStatus(`${i + 1}/${CASES.length}（${c.fps}fps ${c.mode}${c.record ? "・録画あり" : ""}）${SECONDS} 秒…`);
        try {
          out.push({ want: c, r: await HighFps.detectBench({ fps: c.fps, seconds: SECONDS, mode: c.mode, record: c.record }) });
        } catch (e) {
          out.push({ want: c, error: String(e) });
        }
        setRows([...out]);
      }
      setStatus("終わりました");
    } finally {
      setBusy(false);
      if (wasOn) void controller.startCamera();
    }
  };

  const text = JSON.stringify({ kind: "cubevision-detect-bench", at: new Date().toISOString(), ua: navigator.userAgent, rows }, null, 1);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div style={{ marginTop: 12 }}>
      <p class="small muted" style={{ margin: "0 0 8px" }}>
        Swift で読む試し: 撮ったフレームのマーカーを Swift で検出して、1 枚の時間と 1 秒に何枚読めるかを 4 通り × {SECONDS} 秒で測ります。キューブをカメラに向けて、ふつうに回してください。
      </p>
      <div class="btn-row">
        <button class="btn" disabled={busy} onClick={() => void run()}>
          {busy ? "測っています…" : "Swift の検出を測る"}
        </button>
        {rows.length > 0 && !busy && (
          <button class="btn" onClick={() => void copy()}>
            {copied ? "コピーしました" : "結果をコピー"}
          </button>
        )}
      </div>
      {status && <p class="small muted">{status}</p>}
      {rows.map((r) => (
        <p class="small" style={{ margin: "4px 0" }}>
          {line(r)}
        </p>
      ))}
    </div>
  );
}
