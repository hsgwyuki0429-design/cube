// 設定画面の「スマートキューブ」（開発用: 開発用の書き出しがオンのときだけ出す）。MoYu のスマートキューブとつなぎ、回した手と時刻を記録する。
// つないだまま計測すると、開発用の「書き出す」にその範囲の記録が入る（手元で動画の正解にする: docs/native.md の「スマートキューブ」）
import { connectSmartCube, disconnectSmartCube, smartCubeLog, smartCubeStore } from "../app/smartCube";
import { useStore } from "../app/store";
import { shareOrSave } from "./recordingExport";

async function exportCubeLog(): Promise<void> {
  const log = smartCubeLog();
  if (!log) return;
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const name = `cubevision-smartcube-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`;
  await shareOrSave(new File([JSON.stringify(log)], name, { type: "application/json" }), `スマートキューブの記録を書き出しました（${log.packets.length} パケット）`);
}

export function SmartCubeCard() {
  const s = useStore(smartCubeStore, (x) => x);
  return (
    <div class="card" style={{ marginTop: 12 }}>
      <div class="card-head">スマートキューブ（開発用）</div>
      <div class="card-body">
        <p class="small muted" style={{ margin: "0 0 10px" }}>
          {s.status === "connected"
            ? `${s.name} とつながっています。${s.battery !== null ? `電池 ${s.battery}%・` : ""}${s.moves} 手${s.lost ? `・抜け ${s.lost}` : ""}。つないだまま計測すると、開発用の「書き出す」に手と時刻が入ります（アプリの読み取りには使いません）。`
            : s.status === "unsupported"
              ? "Bluetooth が使えません（ネイティブ版か、Bluetooth に対応したブラウザで開いてください）。"
              : s.status === "connecting"
                ? "つないでいます…"
                : "MoYu のスマートキューブ（WeiLong AI・Super WeiLong V2 AI など）とつなぎ、回した手と時刻を記録します。動画の正解を作るためのものです。"}
        </p>
        {s.message && <p class="small" style={{ margin: "0 0 10px" }}>{s.message}</p>}
        {s.status === "connected" && s.recent.length > 0 && (
          <p class="small" style={{ margin: "0 0 10px", fontFamily: "ui-monospace, monospace" }}>
            {s.recent.join(" ")}
          </p>
        )}
        <div class="btn-row">
          {s.status === "connected" ? (
            <button class="btn" onClick={() => void disconnectSmartCube()}>
              切断する
            </button>
          ) : (
            <button class="btn" disabled={s.status === "unsupported" || s.status === "connecting"} onClick={() => void connectSmartCube()}>
              キューブをつなぐ
            </button>
          )}
          <button class="btn" disabled={!smartCubeLog()} onClick={() => void exportCubeLog()}>
            記録を書き出す
          </button>
        </div>
      </div>
    </div>
  );
}
