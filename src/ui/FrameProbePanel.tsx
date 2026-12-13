// ネイティブ版だけ: 「つなぎ」の費用を測る（ネイティブがカメラを持ち、JS へフレームを渡す。src/native/highFps.ts の runFrameProbe）。
// 4 通りを 8 秒ずつ続けて動かし、結果を文字で出す（コピーして送ってもらう）
import { useState } from "preact/hooks";
import { controller } from "../app/controller";
import { type FrameProbeResult, runFrameProbe } from "../native/highFps";

const CASES = [
  { fps: 240, record: true, seconds: 8 },
  { fps: 240, record: false, seconds: 8 },
  { fps: 120, record: true, seconds: 8 },
  { fps: 60, record: true, seconds: 8 },
];

const line = (r: FrameProbeResult) => {
  const n = r.native as { captured?: number; written?: number; dropped?: number; notReady?: number; seconds?: number };
  const capFps = n.seconds ? Math.round((n.captured ?? 0) / n.seconds) : 0;
  return (
    `${r.camera.width}×${r.camera.height} ${Math.round(r.camera.fps)}fps 録画${r.want.record ? "あり" : "なし"}: ` +
    `撮れた ${capFps}fps（落ち ${n.dropped ?? 0}${r.want.record ? `・書けた ${n.written ?? 0}/${n.captured ?? 0}` : ""}）・` +
    `JS が受けた ${r.pulledFps}fps・1 枚 ${r.fetchMs.p50}ms（90% ${r.fetchMs.p90}ms）` +
    (r.frameMs ? `・VideoFrame ${r.frameMs.mean}ms` : "") +
    `・${r.mbPerSec}MB/s・受け口 ${r.base ?? "なし"}${r.error ? `・エラー ${r.error}` : ""}`
  );
};

export function FrameProbePanel() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [results, setResults] = useState<FrameProbeResult[]>([]);
  const [copied, setCopied] = useState(false);

  const run = async () => {
    const wasOn = controller.store.get().camera === "on";
    if (wasOn) controller.stopCamera();
    setBusy(true);
    setResults([]);
    setCopied(false);
    const out: FrameProbeResult[] = [];
    try {
      for (const [i, c] of CASES.entries()) {
        out.push(await runFrameProbe(c, (t) => setStatus(`${i + 1}/${CASES.length}（${c.fps}fps 録画${c.record ? "あり" : "なし"}）${t}`)));
        setResults([...out]);
      }
      setStatus("終わりました");
    } catch (e) {
      setStatus(`止まりました: ${String(e)}`);
    } finally {
      setBusy(false);
      if (wasOn) void controller.startCamera();
    }
  };

  const text = JSON.stringify({ kind: "cubevision-frame-probe", at: new Date().toISOString(), results }, null, 1);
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
        つなぎの試し: ネイティブが 240fps で撮って録画しながら、今のアプリ（JS）へ何枚渡せるかを 4 通り × 8 秒で測ります。カメラの前は何でもかまいません。
      </p>
      <div class="btn-row">
        <button class="btn" disabled={busy} onClick={() => void run()}>
          {busy ? "測っています…" : "フレームの受け渡しを測る"}
        </button>
        {results.length > 0 && !busy && (
          <button class="btn" onClick={() => void copy()}>
            {copied ? "コピーしました" : "結果をコピー"}
          </button>
        )}
      </div>
      {status && <p class="small muted">{status}</p>}
      {results.map((r) => (
        <p class="small" style={{ margin: "4px 0" }}>
          {line(r)}
        </p>
      ))}
    </div>
  );
}
