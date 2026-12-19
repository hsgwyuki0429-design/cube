import { useEffect, useRef, useState } from "preact/hooks";
import { ACCENTS } from "./accent";
import { controller } from "../app/controller";
import { type Settings, settingsStore, updateSettings } from "../app/settings";
import { connectPad, disconnectPad, padStore } from "../app/ganTimer";
import { useStore } from "../app/store";
import { HelpPage } from "./HelpPage";
import { exportLiveLog } from "./liveLogExport";
import { exportRecording } from "./recordingExport";
import { isNative } from "../native/highFps";
import { camLockDenom, nativeCamOn, setCamLockDenom, setNativeCamOn } from "../native/nativeCamera";
import { nativeLiveOn, nativeReadOn, setNativeLiveOn, setNativeReadOn } from "../native/nativeReads";
import { DetectBenchPanel } from "./DetectBenchPanel";
import { FrameProbePanel } from "./FrameProbePanel";
import { GrabProbePanel } from "./GrabProbePanel";
import { SmartCubeCard } from "./SmartCubeCard";
import { UploadCard } from "./UploadCard";

function Field(props: { label: string; desc?: string; children: preact.ComponentChildren }) {
  return (
    <label class="field">
      <span>{props.label}</span>
      <span>{props.children}</span>
      {props.desc && <span class="desc">{props.desc}</span>}
    </label>
  );
}

function Select<K extends keyof Settings>(props: { k: K; options: [Settings[K], string][] }) {
  const v = useStore(settingsStore, (s) => s[props.k]);
  return (
    <select
      value={String(v)}
      onChange={(e) => {
        const raw = (e.target as HTMLSelectElement).value;
        const opt = props.options.find(([o]) => String(o) === raw);
        if (opt) updateSettings({ [props.k]: opt[0] } as Partial<Settings>);
      }}
    >
      {props.options.map(([o, label]) => (
        <option value={String(o)} key={String(o)}>
          {label}
        </option>
      ))}
    </select>
  );
}

function Toggle<K extends keyof Settings>({ k }: { k: K }) {
  const v = useStore(settingsStore, (s) => s[k]);
  return <input type="checkbox" checked={!!v} onChange={(e) => updateSettings({ [k]: (e.target as HTMLInputElement).checked } as Partial<Settings>)} />;
}

// 使うカメラ: 端末が持っているカメラ（前面・背面・超広角など）から選ぶ。名前の一覧はカメラを一度許可すると取れるので、
// それまではインカメラ / 背面の 2 つだけ
function CameraSelect() {
  const cameras = useStore(controller.store, (s) => s.cameras);
  const inUse = useStore(controller.store, (s) => s.cameraInfo?.deviceId ?? "");
  const cameraId = useStore(settingsStore, (s) => s.cameraId);
  const facing = useStore(settingsStore, (s) => s.facingMode);
  if (!cameras.length)
    return (
      <select value={facing} onChange={(e) => updateSettings({ cameraId: "", facingMode: (e.target as HTMLSelectElement).value as "user" | "environment" })}>
        <option value="user">インカメラ（自分側）</option>
        <option value="environment">背面カメラ</option>
      </select>
    );
  const value = cameras.some((c) => c.id === cameraId) ? cameraId : cameras.some((c) => c.id === inUse) ? inUse : "";
  return (
    <select value={value} onChange={(e) => updateSettings({ cameraId: (e.target as HTMLSelectElement).value })}>
      {!value && <option value="">自動</option>}
      {cameras.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

// GAN Smart Timer（Bluetooth）。つないでいる間は、タイマーから手を離した時に始まり、タイマーで止めた時に止まる（タイムはタイマーのもの）
function PadCard() {
  const pad = useStore(padStore, (s) => s);
  return (
    <div class="card" style={{ marginTop: 12 }}>
      <div class="card-head">GAN タイマー</div>
      <div class="card-body">
        <p class="small muted" style={{ margin: "0 0 10px" }}>
          {pad.status === "connected"
            ? `${pad.name} とつながっています。タイマーから手を離すと始まり、タイマーで止めると止まります（タイムはタイマーのもの。手順はカメラで読みます）。`
            : pad.status === "unsupported"
              ? "このブラウザは Bluetooth に対応していません。iPhone は Bluefy などの Bluetooth に対応したブラウザで開いてください。"
              : pad.status === "connecting"
                ? "つないでいます…"
                : "GAN Smart Timer を Bluetooth でつなぐと、開始・停止とタイムをタイマーで計ります。"}
        </p>
        {pad.message && <p class="small" style={{ margin: "0 0 10px" }}>{pad.message}</p>}
        {pad.status === "connected" ? (
          <button class="btn" onClick={disconnectPad}>
            切断する
          </button>
        ) : (
          <button class="btn" disabled={pad.status === "unsupported" || pad.status === "connecting"} onClick={() => void connectPad()}>
            タイマーをつなぐ
          </button>
        )}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const info = useStore(controller.store, (s) => s.cameraInfo);
  const [nativeOn, setNativeOn] = useState(nativeCamOn());
  const [lockDenom, setLockDenom] = useState(camLockDenom());
  const [readOn, setReadOn] = useState(nativeReadOn());
  const [liveOn, setLiveOn] = useState(nativeLiveOn());
  const facing = useStore(settingsStore, (s) => s.facingMode);
  const cameraId = useStore(settingsStore, (s) => s.cameraId);
  const devOn = useStore(settingsStore, (s) => s.debug || s.devExport);
  useEffect(() => {
    controller.refreshCameras();
  }, []);
  // カメラを変えたら、動いているカメラをそのまま切り替える
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (controller.store.get().camera === "on" && !controller.store.get().demo) void controller.startCamera();
  }, [facing, cameraId]);

  return (
    <div class="page settings">
      <h2>設定</h2>
      <div class="card">
        <div class="card-head">カメラ</div>
        <div class="card-body form">
          <Field label="使うカメラ" desc={info ? `使用中: ${info.label || "カメラ"}（${info.width}×${info.height}${info.frameRate ? `・${Math.round(info.frameRate)}fps` : ""}）` : "カメラを一度許可すると、超広角などのカメラも選べます"}>
            <CameraSelect />
          </Field>
        </div>
      </div>

      <div class="card" style={{ marginTop: 12 }}>
        <div class="card-head">表示</div>
        <div class="card-body form">
          <Field label="手順の表記" desc="持ち方基準: いまの持ち方で見た R・U。色基準: 白 = U・緑 = F で固定">
            <Select k="notation" options={[["relative", "持ち方基準"], ["absolute", "色基準"]]} />
          </Field>
          <Field label="見た目" desc="プレイ画面の見た目。ブルータリズム: 白い地に黒い太い線。ターミナル風: 黒い地に細い等幅の文字。雑誌: 生成りの紙に大きなセリフ体の数字と細い罫線">
            <Select k="look" options={[["brutal", "ブルータリズム"], ["terminal", "ターミナル風"], ["magazine", "雑誌"]]} />
          </Field>
          <Field label="アクセントの色" desc="次に回す手・今いるブロック・自己ベストなどの色">
            <Select k="accent" options={ACCENTS.map(([id, label]) => [id, label] as [string, string])} />
          </Field>
          <Field label="3D キューブの向き">
            <Select k="cube3dView" options={[["camera", "カメラの映像と同じ向き"], ["fixed", "固定（白上・緑前）"]]} />
          </Field>
          <Field label="読み取りを表示" desc="カメラの映像の上に、読み取った面の格子とマスを重ねます。直接読めたマスはそのステッカーの色、前のフレームから引き継いだマスは薄い印、読めないマスは赤い ×。面の札は直接読めたマスの数です">
            <Toggle k="showReadings" />
          </Field>
                    <Field label="撮り方の案内" desc="キューブが小さい・暗い・端に寄っているときなどに、直してほしいことを画面の上に 1 行で出します（ソルブ中・インスペクション中は出しません）">
            <Toggle k="captureAdvice" />
          </Field>
        </div>
      </div>

      <div class="card" style={{ marginTop: 12 }}>
        <div class="card-head">タイマー</div>
        <div class="card-body form">
          <Field label="インスペクション（15 秒）">
            <Toggle k="inspection" />
          </Field>
          <Field label="効果音">
            <Toggle k="sound" />
          </Field>
        </div>
      </div>

      <PadCard />

      {devOn && <SmartCubeCard />}
      {devOn && isNative() && <UploadCard />}

      <div class="card" style={{ marginTop: 12 }}>
        <div class="card-head">ライブの記録</div>
        <div class="card-body">
          <p class="small muted" style={{ margin: "0 0 10px" }}>
            直前 2 分間にライブが読み取った内容（マーカーの ID・色・位置と、追跡の結果）をファイルにして送れます。追従がおかしかったソルブの直後に書き出してください。映像は入りません。
          </p>
          <button class="btn" onClick={() => void exportLiveLog()}>
            ライブの記録を書き出す
          </button>
          <p class="small muted" style={{ margin: "14px 0 10px" }}>
            直前のソルブの録画（精密解析に使った映像）と、録画の設定・タイマーの開始と停止・解析の結果をファイルにします。開発用です。映像が入るので、送る相手に気をつけてください。iPhone では共有シートの「ファイルに保存」を選んでください（写真に保存すると解析の情報が消えることがあります）。次のソルブを始めると前の録画は消えます。
          </p>
          <button class="btn" onClick={() => void exportRecording()}>
            録画を書き出す
          </button>
          <div class="form" style={{ marginTop: 14 }}>
            <Field label="開発用の書き出し" desc="止めた後の画面に「書き出す」と最後のソルブの様子（止めた後の待ち・解析の結果・ソルブ中の fps など）を出します。「書き出す」は録画・ライブの記録・様子を 1 つのファイルにします（精密解析が終わってから押せます。iPhone は「ファイルに保存」）。映像が入るので、送る相手に気をつけてください">
              <Toggle k="devExport" />
            </Field>
          </div>
          {devOn && <GrabProbePanel />}
        </div>
      </div>

      {isNative() && (
        <div class="card" style={{ marginTop: 12 }}>
          <div class="card-head">高い fps で撮る（ネイティブ版）</div>
          <div class="card-body">
            <p class="small muted" style={{ margin: "0 0 10px" }}>
              背面カメラを 240fps・120fps で撮って、そのまま解析します。撮った動画は写真にも保存します（開発用: fps ごとの比べに使います）。
            </p>
            <div class="btn-row">
              <button class="btn" onClick={() => controller.store.set({ screen: "analyze", analyzeTab: "free-video" })}>
                撮って解析する
              </button>
              <button class="btn" onClick={() => controller.store.set({ screen: "analyze", analyzeTab: "bench" })}>
                測るモード
              </button>
            </div>
            <label class="field" style={{ marginTop: 12 }}>
              <span>ネイティブのカメラを使う（背面）</span>
              <span>
                <input
                  type="checkbox"
                  checked={nativeOn}
                  onChange={(e) => {
                    const on = (e.target as HTMLInputElement).checked;
                    setNativeCamOn(on);
                    setNativeOn(on);
                    if (controller.store.get().camera === "on") {
                      controller.stopCamera();
                      void controller.startCamera();
                    }
                  }}
                />
              </span>
              <span class="desc">背面カメラをネイティブが 240fps で動かし、タイマーの録画も 240fps で残します（開発用の「書き出す」が 2 つのファイルになります）。映らない・おかしいときはオフにすると今までのカメラに戻ります</span>
            </label>
            <label class="field" style={{ marginTop: 12 }}>
              <span>精密解析を Swift で全部読む（試し）</span>
              <span>
                <input
                  type="checkbox"
                  checked={readOn}
                  onChange={(e) => {
                    const on = (e.target as HTMLInputElement).checked;
                    setNativeReadOn(on);
                    setReadOn(on);
                  }}
                />
              </span>
              <span class="desc">ネイティブのカメラのタイマーで、精密解析が録画を読まず、Swift がカメラの全フレーム（240fps）を読んだ結果だけで解きます。次のソルブから効きます。開発用の「書き出す」に読んだ結果と、何枚読めたかが入ります</span>
            </label>
            <label class="field" style={{ marginTop: 12 }}>
              <span>ライブも Swift で読む（試し）</span>
              <span>
                <input
                  type="checkbox"
                  checked={liveOn}
                  onChange={(e) => {
                    const on = (e.target as HTMLInputElement).checked;
                    setNativeLiveOn(on);
                    setLiveOn(on);
                    // 動いているネイティブのカメラは始め直して効かせる
                    if (controller.native) void controller.startCamera();
                  }}
                />
              </span>
              <span class="desc">ネイティブのカメラで、ライブの追跡と 3D も Swift が読んだ結果（キューブ当てはめ）で動かします（1 秒 60 枚ほどに間引いて）。上の「精密解析を Swift で全部読む」と一緒なら、Swift が読むのは 1 回だけで両方が同じ読みを使います</span>
            </label>
            <label class="field" style={{ marginTop: 12 }}>
              <span>カメラの固定（ネイティブのカメラ）</span>
              <span>
                <select
                  value={String(lockDenom)}
                  onChange={(e) => {
                    const n = Number((e.target as HTMLSelectElement).value);
                    setCamLockDenom(n);
                    setLockDenom(n);
                    if (controller.store.get().camera === "on") {
                      controller.stopCamera();
                      void controller.startCamera();
                    }
                  }}
                >
                  <option value="0">しない（自動）</option>
                  <option value="500">1/500 秒</option>
                  <option value="1000">1/1000 秒</option>
                  <option value="2000">1/2000 秒</option>
                </select>
              </span>
              <span class="desc">カメラが動き出して 1.5 秒後に、シャッターをこの速さに・ピントと色合いをその時の値で止めます（速い回転のぶれを減らす。開発用）。明るさは ISO を上げて合わせるので、暗い所では画面がざらつく・暗くなります。固定した値は書き出しの native.lock に入ります</span>
            </label>
            <FrameProbePanel />
            <DetectBenchPanel />
          </div>
        </div>
      )}

      <details class="help-details" id="help">
        <summary>使い方</summary>
        <HelpPage />
      </details>
    </div>
  );
}
