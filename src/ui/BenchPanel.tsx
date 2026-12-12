// 測るモードの画面（src/app/bench.ts）: 動画をためておき、URL の設定ごとに同じ動画を精密解析して、待ち時間と結果を並べる
import { useEffect, useState } from "preact/hooks";
import { type BenchRow, type BenchVideo, addBenchVideo, benchQueue, benchResults, benchVideos, clearBenchResults, exportBench, isBenchRun, parseVariants, removeBenchVideo, resumeBench, runBenchStep, startBench, stopBench } from "../app/bench";
import { isNative, recordHighFps } from "../native/highFps";

const VKEY = "cv-bench-variants";
const DEFAULT_VARIANTS = "# 1 行 1 つの設定（URL の ? の後ろ）。空の行 = 既定\n\nvmaxfps=240\nvmaxfps=60\nvmaxfps=30";

const sec = (ms: number | null) => (ms === null ? "-" : (ms / 1000).toFixed(2));

export function BenchPanel() {
  const [videos, setVideos] = useState<BenchVideo[]>([]);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [variants, setVariants] = useState(() => localStorage.getItem(VKEY) ?? DEFAULT_VARIANTS);
  const [repeats, setRepeats] = useState(1);
  const [rows, setRows] = useState<BenchRow[]>(benchResults);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = isBenchRun();

  const reload = async () => {
    const v = await benchVideos();
    setVideos(v);
    setPick((p) => new Set([...p].filter((id) => v.some((x) => x.id === id))));
  };
  useEffect(() => {
    void reload();
    if (running) void runBenchStep(setStatus);
  }, []);
  useEffect(() => localStorage.setItem(VKEY, variants), [variants]);

  const add = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true);
    try {
      for (const f of Array.from(files)) await addBenchVideo(f);
    } finally {
      setBusy(false);
      await reload();
    }
  };
  const shoot = async () => {
    try {
      const r = await recordHighFps(240);
      if (r) await addBenchVideo(r.file);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
    await reload();
  };
  const q = benchQueue();
  const vs = parseVariants(variants);
  const chosen = videos.filter((v) => pick.has(v.id)).map((v) => v.id);

  if (running)
    return (
      <div class="result-block">
        <div class="result-head">測るモード（実行中）</div>
        <p class="small">{status ?? "準備しています…"}</p>
        <p class="muted small">1 回ごとに画面を読み直します。画面を開いたままにしてください。</p>
        <div class="btn-row">
          <button class="btn" onClick={stopBench}>
            止める
          </button>
        </div>
      </div>
    );

  return (
    <div class="result-block bench">
      <div class="result-head">測るモード</div>
      <p class="muted small" style={{ marginTop: 0 }}>
        同じ動画を、URL の設定ごとに精密解析して、待ち時間と結果を並べます（揃った状態から撮り、最後に揃えた動画）。設定は 1 回ごとに画面を読み直して切り替えます。
        vmaxfps=240 は動画を間引かない上限（既定 120）。ほかは thin=1・deepms=30・refinepool=0 など。
      </p>
      <div class="small" style={{ fontWeight: 600 }}>動画</div>
      {videos.length === 0 && <p class="muted small">まだありません</p>}
      {videos.map((v) => (
        <label key={v.id} class="small" style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}>
          <input type="checkbox" checked={pick.has(v.id)} onChange={(e) => setPick((p) => { const n = new Set(p); (e.target as HTMLInputElement).checked ? n.add(v.id) : n.delete(v.id); return n; })} />
          <span style={{ flex: 1 }}>
            {v.name}（{(v.size / 1e6).toFixed(0)}MB）
          </span>
          <button class="btn small" onClick={() => void removeBenchVideo(v.id).then(reload)}>
            消す
          </button>
        </label>
      ))}
      <div class="btn-row" style={{ margin: "8px 0" }}>
        <label class="btn">
          動画を足す
          <input type="file" multiple accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" style={{ display: "none" }} disabled={busy} onChange={(e) => void add((e.target as HTMLInputElement).files)} />
        </label>
        {isNative() && (
          <button class="btn" onClick={() => void shoot()}>
            240fps で撮って足す
          </button>
        )}
      </div>
      <div class="small" style={{ fontWeight: 600 }}>設定（{vs.length} 通り）</div>
      <textarea rows={6} style={{ width: "100%", fontFamily: "monospace" }} value={variants} onInput={(e) => setVariants((e.target as HTMLTextAreaElement).value)} />
      <label class="small" style={{ display: "block", margin: "6px 0" }}>
        くり返し <input type="number" min={1} max={10} value={repeats} style={{ width: 50 }} onInput={(e) => setRepeats(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))} /> 回（全部で {chosen.length * vs.length * repeats} 回）
      </label>
      <div class="btn-row">
        <button class="btn primary" disabled={!chosen.length} onClick={() => startBench(chosen, vs, repeats)}>
          測る
        </button>
        {q && q.next < q.jobs.length && (
          <button class="btn" onClick={resumeBench}>
            続きから（{q.next}/{q.jobs.length}）
          </button>
        )}
      </div>
      {status && <p class="small">{status}</p>}
      <div class="small" style={{ fontWeight: 600, marginTop: 12 }}>結果（{rows.length}）</div>
      <div style={{ overflowX: "auto" }}>
        <table class="small" style={{ borderCollapse: "collapse", whiteSpace: "nowrap" }}>
          <thead>
            <tr>
              {["動画", "設定", "待ち 秒", "fps", "解析", "完成", "手（推定）", "段", "開始", "終了"].map((h) => (
                <th key={h} style={{ textAlign: "left", padding: "2px 6px" }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td style={{ padding: "2px 6px" }}>{r.video}</td>
                <td style={{ padding: "2px 6px" }}>{r.variant || "既定"}</td>
                <td style={{ padding: "2px 6px" }}>{r.error ? `失敗: ${r.error}` : sec(r.waitMs)}</td>
                <td style={{ padding: "2px 6px" }}>{r.fileFps?.toFixed(0) ?? "-"}</td>
                <td style={{ padding: "2px 6px" }}>{r.analyzed ?? "-"}</td>
                <td style={{ padding: "2px 6px" }}>{r.solved ? "○" : "×"}</td>
                <td style={{ padding: "2px 6px" }}>
                  {r.moves}（{r.inferred}）
                </td>
                <td style={{ padding: "2px 6px" }}>{r.stage ?? "-"}</td>
                <td style={{ padding: "2px 6px" }}>
                  {sec(r.start)}
                  {r.startUncertain ? "?" : ""}
                </td>
                <td style={{ padding: "2px 6px" }}>
                  {sec(r.end)}
                  {r.endUncertain ? "?" : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div class="btn-row" style={{ marginTop: 8 }}>
        <button class="btn" disabled={!rows.length} onClick={() => void exportBench()}>
          結果を書き出す
        </button>
        <button class="btn" disabled={!rows.length} onClick={() => (clearBenchResults(), setRows([]))}>
          結果を消す
        </button>
      </div>
    </div>
  );
}
