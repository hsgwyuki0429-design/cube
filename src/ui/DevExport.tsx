// 止めた後の画面の開発用の「書き出す」と、最後のソルブの様子（文字だけ）。?debug か設定の「開発用の書き出し」がオンのときだけ出す。
// 精密解析が終わるまでは押せない（「解析中」）。書き出すのは src/ui/bundleExport.ts、要約は src/app/solveSummary.ts
import { useEffect, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { summaryLines } from "../app/solveSummary";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import { hasToken, uploadAvailable } from "../native/upload";
import { bundleStore, devExportOn, exportBundle, prepareBundle, sendBundle, sendStore, summaryOf } from "./bundleExport";

export function DevExport() {
  const on = useStore(settingsStore, (s) => devExportOn(s));
  const t = useStore(timerStore, (s) => ({ id: s.phase === "done" ? (s.result?.id ?? null) : null, analysis: s.result?.analysis }));
  useStore(bundleStore, (s) => s.rev);
  const send = useStore(sendStore, (s) => s);
  // ワンタップで送る（ネイティブ版で送り先の鍵があるときだけ: 設定 → 送り先）
  const [canSend, setCanSend] = useState(false);
  useEffect(() => {
    if (on && uploadAvailable()) void hasToken().then(setCanSend, () => setCanSend(false));
  }, [on]);
  const cap = controller.lastRecording;
  const mine = !!cap && !!t.id && cap.live?.solveId === t.id;
  const settled = mine && (!!cap.result || !!cap.error);
  // 後からオンにした: 材料をいま作る
  useEffect(() => {
    if (on && settled && cap && !cap.bundle) void prepareBundle(cap);
  }, [on, settled, cap]);
  if (!on || !t.id) return null;
  const ready = mine && !!cap.bundle;
  const label = !mine ? (t.analysis === "pending" ? "解析中" : "録画なし") : !settled ? "解析中" : !ready ? "準備中" : "書き出す";
  const lines = ready ? summaryLines(summaryOf(cap!)) : [];
  // 精密解析を Swift で全部読んだとき（設定の「Swift で全部読む」）: 何枚読めたか
  const nr = ready ? cap!.nativeReads?.stats : null;
  if (nr) lines.unshift(`Swift で読んだ ${nr.read} 枚（${nr.readFps} 枚/秒・読めず ${nr.dropped}/${nr.offered}）・検出 ${nr.detectMs.mean ?? "?"}ms・当てはめ ${nr.fitMs.mean ?? "?"}ms・最大の遅れ ${nr.maxLagMs}ms`);
  return (
    <div class="dev-export">
      <div class="dev-export-head">
        <span>開発用</span>
        <button class="pill" disabled={!ready} onClick={() => void exportBundle()}>
          {label}
        </button>
        {canSend && (
          <button class="pill" disabled={!ready || send.busy} onClick={() => void sendBundle()}>
            {send.busy ? "送っています" : "送る"}
          </button>
        )}
      </div>
      {send.text && <p class="small muted" style={{ margin: "4px 0 0" }}>{send.text}</p>}
      {lines.length > 0 && (
        <pre class="dev-summary" aria-label="最後のソルブの様子">
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}
