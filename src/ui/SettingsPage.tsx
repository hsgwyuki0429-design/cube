// 設定: ふだん使う好みだけを最初の画面に出し、使い方と開発・試し用は 1 段奥の画面に分ける（見た目は src/split.css の「設定」）
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { ACCENTS, BASES, pickBase } from "./accent";
import { controller } from "../app/controller";
import { settingsStore, updateSettings } from "../app/settings";
import { requestedFacing } from "../app/cameraPick";
import { useNativeCamera } from "../native/nativeCamera";
import { connectPad, disconnectPad, padStore } from "../app/ganTimer";
import { useStore } from "../app/store";
import { Band } from "./Band";
import { HelpPage } from "./HelpPage";
import { DevSettings } from "./DevSettings";
import { Card, Field, Segments, SettingsLink, Toggle } from "./settingsParts";
import { VersionLine } from "./VersionLine";

// 使うカメラ: 端末が持っているカメラ（前面・背面・超広角など）から選ぶ。名前の一覧はカメラを一度許可すると取れるので、
// それまではインカメラ / 背面の 2 つだけ。背面をネイティブのカメラ（240fps）で撮るときも 2 つだけ: 背面のどのレンズを選んでも広角で撮っていて、
// 超広角を選んでも効かなかった。レンズは「カメラの倍率」で選ぶ
function CameraSelect({ native }: { native: boolean }) {
  const cameras = useStore(controller.store, (s) => s.cameras);
  const inUse = useStore(controller.store, (s) => s.cameraInfo?.deviceId ?? "");
  const cameraId = useStore(settingsStore, (s) => s.cameraId);
  const facing = useStore(settingsStore, (s) => s.facingMode);
  if (!cameras.length || native)
    return (
      <select value={native ? "environment" : facing} onChange={(e) => updateSettings({ cameraId: "", facingMode: (e.target as HTMLSelectElement).value as "user" | "environment" })}>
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

// GAN Smart Timer（Bluetooth）。つないでいる間は、タイマーから手を離した時に始まり、タイマーで止めた時に止まる（タイムはタイマーのもの）。
// Bluetooth が使えない所（iPhone のアプリ・Safari）ではつなげないので出さない
function PadCard() {
  const pad = useStore(padStore, (s) => s);
  if (pad.status === "unsupported") return null;
  const on = pad.status === "connected";
  return (
    <Card title="GAN タイマー">
      <Field label={on ? pad.name : pad.status === "connecting" ? "つないでいます…" : "つないでいません"} desc={pad.message ?? "つなぐと、開始・停止とタイムを GAN Smart Timer で計ります（手順はカメラで読みます）"}>
        <button class="btn" disabled={pad.status === "connecting"} onClick={() => (on ? disconnectPad() : void connectPad())}>
          {on ? "切断する" : "つなぐ"}
        </button>
      </Field>
    </Card>
  );
}

// アクセントの色: 色の四角から選ぶ
function AccentPicker() {
  const accent = useStore(settingsStore, (s) => s.accent);
  return (
    <div class="set-colors" role="group" aria-label="アクセントの色">
      {ACCENTS.map(([id, label, color]) => (
        <button key={id} style={{ background: color }} aria-label={label} title={label} aria-pressed={accent === id} onClick={() => updateSettings({ accent: id })} />
      ))}
    </div>
  );
}

// 背景の色・文字と線の色: 読めない組み合わせになるときは、もう片方も入れ替わる（pickBase）
function BasePicker({ k, label }: { k: "paper" | "ink"; label: string }) {
  const paper = useStore(settingsStore, (s) => s.paper);
  const ink = useStore(settingsStore, (s) => s.ink);
  const now = { paper, ink };
  return (
    <div class="set-colors base" role="group" aria-label={label}>
      {BASES.map(([id, name, color]) => (
        <button key={id} style={{ background: color }} aria-label={name} title={name} aria-pressed={now[k] === id} onClick={() => updateSettings(pickBase(now, k, id))} />
      ))}
    </div>
  );
}

export function SettingsPage() {
  const [view, setView] = useState<"main" | "help" | "dev">("main");
  const info = useStore(controller.store, (s) => s.cameraInfo);
  const facing = useStore(settingsStore, (s) => s.facingMode);
  const cameraId = useStore(settingsStore, (s) => s.cameraId);
  const zoom = useStore(settingsStore, (s) => s.cameraZoom);
  const cameras = useStore(controller.store, (s) => s.cameras);
  const asked = requestedFacing(settingsStore.get(), cameras);
  const native = !!asked && useNativeCamera(asked);
  const page = useRef<HTMLDivElement>(null);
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
  }, [facing, cameraId, zoom]);
  // 奥の画面へ移ったら・戻ったら、先頭から見せる
  useLayoutEffect(() => {
    page.current?.scrollIntoView({ block: "start" });
  }, [view]);

  if (view !== "main")
    return (
      <div class="page settings" ref={page} key={view}>
        <Band
          title
          label={
            <button class="pl-back" onClick={() => setView("main")}>
              ‹ 設定に戻る
            </button>
          }
          main={view === "help" ? "使い方" : "開発・試し用"}
        />
        <div class="set-cols">{view === "help" ? <HelpPage /> : <DevSettings />}</div>
      </div>
    );
  return (
    <div class="page settings" ref={page} key={view}>
      <Band title main="設定" />
      <div class="set-cols">
      <div class="set-col">
      <Card title="カメラ">
        <Field label="使うカメラ" desc={info ? `使用中: ${info.label || "カメラ"}（${info.width}×${info.height}${info.frameRate ? `・${Math.round(info.frameRate)}fps` : ""}）` : "カメラを一度許可すると、超広角なども選べます"}>
          <CameraSelect native={native} />
        </Field>
        {native && (
          <Field label="カメラの倍率" desc="0.5 倍: 近くに置くとき。2 倍: 遠くに置くとき。ふだんは 1 倍" group>
            <Segments k="cameraZoom" options={[[0.5, "0.5 倍"], [1, "1 倍"], [2, "2 倍"]]} />
          </Field>
        )}
        <Field label="撮り方の案内" desc="小さい・暗い・端に寄っているときに、直し方を 1 行で出します">
          <Toggle k="captureAdvice" />
        </Field>
        <Field label="角度の画面を自動で出す" desc="回す前にスマホの角度がずれていると出ます。映像の右上の「角度」を押せば、いつでも出せます">
          <Toggle k="angleFit" />
        </Field>
      </Card>

      <Card title="タイマー">
        <Field label="インスペクション（15 秒）">
          <Toggle k="inspection" />
        </Field>
        <Field label="効果音">
          <Toggle k="sound" />
        </Field>
      </Card>

      </div>
      <div class="set-col">
      <Card title="表示">
        <Field label="手順の表記" desc="持ち方: いまの持ち方で見た R・U。色: 白を U・緑を F に固定" group>
          <Segments k="notation" options={[["relative", "持ち方"], ["absolute", "色"]]} />
        </Field>
        <Field label="3D キューブの向き" desc="固定: いつも白が上・緑が前" group>
          <Segments k="cube3dView" options={[["camera", "カメラと同じ"], ["fixed", "固定"]]} />
        </Field>
        <Field label="動画と比べる：線を重ねる" desc="読み取ったキューブの線を、ソルブの動画に描きます">
          <Toggle k="compareLines" />
        </Field>
        <Field label="アクセントの色" desc="次に回す手・自己ベストなどの色" group>
          <AccentPicker />
        </Field>
        <Field label="背景の色" desc="はじめは白" group>
          <BasePicker k="paper" label="背景の色" />
        </Field>
        <Field label="文字と線の色" desc="はじめは黒。背景と両方が明るい色・暗い色になるときは、読めるようにもう片方も変わります" group>
          <BasePicker k="ink" label="文字と線の色" />
        </Field>
      </Card>

      <PadCard />

      <nav class="set-links" aria-label="ほかの設定">
        <SettingsLink label="使い方" onClick={() => setView("help")} />
        <SettingsLink label="開発・試し用" note="書き出し・スマートキューブ・Swift の試し" onClick={() => setView("dev")} />
      </nav>
      <VersionLine />
      </div>
      </div>
    </div>
  );
}
