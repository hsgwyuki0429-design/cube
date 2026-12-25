// 止めた後の画面の開発用の「書き出す」と、最後のソルブの様子（文字だけ）。?debug か設定の「開発用の書き出し」がオンのときだけ出す。
// 精密解析が終わるまでは押せない（「解析中」）。書き出すのは src/ui/bundleExport.ts、要約は src/app/solveSummary.ts
import { useEffect, useState } from "preact/hooks";
import { controller } from "../app/controller";
import { settingsStore } from "../app/settings";
import { summaryLines } from "../app/solveSummary";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import type { NativeRecording } from "../native/highFps";
import { type ReadsSummary, nativeLiveTeam } from "../native/nativeReads";
import { hasToken, uploadAvailable } from "../native/upload";
import { bundleStore, devExportOn, exportBundle, prepareBundle, sendBundle, sendStore, summaryOf } from "./bundleExport";

const dropsText = (d: NonNullable<NativeRecording["drops"]>): string => {
  const n = (d.late ?? 0) + (d.buffers ?? 0) + (d.other ?? 0);
  return n ? `${n}（遅れ ${d.late ?? 0}・置き場なし ${d.buffers ?? 0}・ほか ${d.other ?? 0}）` : "0";
};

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
  // 精密解析を Swift で全部読んだとき: 何枚読めたか
  const nr = ready ? cap!.nativeReads?.stats : null;
  if (nr) lines.unshift(`Swift で読んだ ${nr.read} 枚（${nr.readFps} 枚/秒・読めず ${nr.dropped}/${nr.offered}）・検出 ${nr.detectMs.mean ?? "?"}ms・当てはめ ${nr.fitMs.mean ?? "?"}ms・最大の遅れ ${nr.maxLagMs}ms`);
  // ライブの読み方ごとに比べる: ライブの 1 枚の時間と、計測中の Swift の読みの抜け・遅れ
  const rs = ready ? (cap!.bundle!.nativeReads?.meta.solve as ReadsSummary | null | undefined) : null;
  if (rs) lines.unshift(`計測中の Swift の読み ${rs.perSec} 枚/秒・最長の抜け ${rs.maxGapMs}ms・届くまで 中央 ${rs.lagMs.p50}ms 最大 ${rs.lagMs.max}ms`);
  const lp = mine && cap?.live ? controller.perf.between(cap.live.startT, cap.live.endT).filter((r) => r.nat) : [];
  if (lp.length) lines.unshift(`${nativeLiveTeam() ? "ライブ 8 本の多数決" : "ライブ Swift・間引き"} ${Math.round(lp.reduce((s, r) => s + (r.nat ?? 0), 0) / lp.length)} 枚/秒・1 枚 平均 ${(lp.reduce((s, r) => s + (r.natMs ?? 0), 0) / lp.length).toFixed(2)}ms・最大 ${Math.max(...lp.map((r) => r.natMax ?? 0))}ms`);
  // カメラが捨てた枚数と本体の熱（ネイティブの録画）
  const nm = ready ? (cap!.bundle!.native?.meta as Partial<NativeRecording> | undefined) : undefined;
  if (nm?.drops) lines.unshift(`カメラ 撮れた ${nm.captured} 枚・抜け ${dropsText(nm.drops)}・熱 ${nm.thermal?.join("→") ?? "?"}${nm.lowPower ? "・低電力モード" : ""}${nm.load?.battery?.charging ? "・充電中" : ""}`);
  if (nm?.load?.readMs) lines.unshift(`Swift の 1 枚 検出 ${nm.load.readMs.detect}ms・当てはめ ${nm.load.readMs.fit}ms・使ったコア ${nm.load.cores ?? "?"} 個`);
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
