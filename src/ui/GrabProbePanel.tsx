// 開発用: ライブがカメラのフレームから画素を取り出すやり方ごとの時間を、実機で測る（src/vision/grabProbe.worker.ts）。
// 今のライブは OffscreenCanvas に描いて getImageData で全体を読む。VideoFrame.copyTo で YUV のまま取り出す・マーカーのあたりだけ取り出す方が
// 速ければ、ライブの 1 フレームを軽くできる（docs/history.md の「1 フレームを速くする」）。8 秒。結果を文字で出す（コピーして送ってもらう）
import { useState } from "preact/hooks";
import { controller } from "../app/controller";
import { CameraSource } from "../vision/camera";
import type { GrabSample } from "../vision/grabProbe.worker";

const SECONDS = 8;
const SKIP = 15; // 始めのフレーム（カメラが落ち着く前）は数えない

const stat = (xs: number[]) => {
  if (!xs.length) return "-";
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1);
  return `中央 ${q(0.5)}・90% ${q(0.9)}ms`;
};

export function GrabProbePanel() {
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [json, setJson] = useState("");
  const [copied, setCopied] = useState(false);

  const run = async () => {
    const wasOn = controller.store.get().camera === "on";
    if (wasOn) controller.stopCamera();
    setBusy(true);
    setLines(["測っています…"]);
    setCopied(false);
    const cam = new CameraSource();
    const worker = new Worker(new URL("../vision/grabProbe.worker.ts", import.meta.url), { type: "module" });
    const samples: GrabSample[] = [];
    try {
      const info = await cam.start({ facingMode: "environment" });
      const video = cam.video;
      let pending = false;
      let offered = 0;
      worker.onmessage = (ev: MessageEvent<GrabSample>) => {
        pending = false;
        if (offered > SKIP) samples.push(ev.data);
      };
      const end = performance.now() + SECONDS * 1000;
      await new Promise<void>((done) => {
        const tick = () => {
          if (performance.now() > end) return done();
          if (!pending && video.readyState >= 2) {
            try {
              const frame = new VideoFrame(video, { timestamp: Math.round(performance.now() * 1000) });
              pending = true;
              offered++;
              worker.postMessage({ frame, w: video.videoWidth, h: video.videoHeight }, [frame]);
            } catch (e) {
              samples.push({ drawMs: 0, readMs: 0, error: `VideoFrame: ${e}` });
            }
          }
          if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback(tick);
          else requestAnimationFrame(tick);
        };
        tick();
      });
      const pick = (k: keyof GrabSample) => samples.map((s) => s[k]).filter((v): v is number => typeof v === "number");
      const first = samples.find((s) => s.format !== undefined);
      const errors = [...new Set(samples.map((s) => s.error).filter(Boolean))];
      const out = [
        `${info.width}×${info.height}・${samples.length} 枚・形式 ${first?.format ?? "?"}（${first?.matrix ?? "?"}・${first?.fullRange === true ? "全範囲" : first?.fullRange === false ? "狭い範囲" : "?"}）`,
        `描く ${stat(pick("drawMs"))}／getImageData ${stat(pick("readMs"))}`,
        `copyTo 全体 ${stat(pick("copyMs"))}／RGBA にする ${stat(pick("convMs"))}／copyTo 真ん中の半分 ${stat(pick("roiMs"))}`,
        `2 つのやり方の画素の差 ${stat(pick("diff")).replace(/ms/g, "")}`,
        ...(errors.length ? [`エラー: ${errors.join(" / ")}`] : []),
      ];
      setLines(out);
      setJson(JSON.stringify({ kind: "cubevision-grab-probe", at: new Date().toISOString(), ua: navigator.userAgent, camera: info, lines: out, samples }, null, 0));
    } catch (e) {
      setLines([`エラー: ${e}`]);
    } finally {
      worker.terminate();
      cam.stop();
      setBusy(false);
      if (wasOn) void controller.startCamera();
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div style={{ marginTop: 12 }}>
      <p class="small muted" style={{ margin: "0 0 8px" }}>
        ライブの取り出し方を測る: 背面カメラのフレームから画素を取り出す時間を、今のやり方（描いて読む）と YUV のまま取り出すやり方で {SECONDS} 秒比べます。
      </p>
      <div class="btn-row">
        <button class="btn" disabled={busy} onClick={() => void run()}>
          {busy ? "測っています…" : "取り出し方を測る"}
        </button>
        {json && !busy && (
          <button class="btn" onClick={() => void copy()}>
            {copied ? "コピーしました" : "結果をコピー"}
          </button>
        )}
      </div>
      {lines.map((l) => (
        <p class="small" style={{ margin: "4px 0" }}>
          {l}
        </p>
      ))}
    </div>
  );
}
