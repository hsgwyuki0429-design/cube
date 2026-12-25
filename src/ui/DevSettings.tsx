// 設定の「開発・試し用」: 書き出し・スマートキューブ・ネイティブ版の試し（ふだんは触らない）
import { useState } from "preact/hooks";
import { controller } from "../app/controller";
import { isNative } from "../native/highFps";
import { camLockDenom, nativeCamOn, nativeViewOn, setCamLockDenom, setNativeCamOn, setNativeViewOn } from "../native/nativeCamera";
import { type NativeLiveMode, liveDelayMs, nativeLiveMode, setLiveDelayMs, setNativeLiveMode } from "../native/nativeReads";
import { Card, Field, Switch, Toggle } from "./settingsParts";
import { SmartCubeCard } from "./SmartCubeCard";
import { UploadCard } from "./UploadCard";

export function DevSettings() {
  return (
    <>
      <div class="set-col">
      <Card title="書き出し">
        <Field label="開発用の書き出し" desc="止めた後の画面に「書き出す」と、最後のソルブの様子を出します。録画・ライブの記録・解析の結果が 1 つのファイルになります。映像が入るので送る相手に注意。iPhone は「ファイルに保存」で">
          <Toggle k="devExport" />
        </Field>
        <Field label="読み取りを表示" desc="カメラの映像に、キューブの角の線と、読めたマスの色の点を重ねます。回っている層は線の色が変わります">
          <Toggle k="showReadings" />
        </Field>
      </Card>
      {isNative() && <SmartCubeCard />}
      </div>
      <div class="set-col">{isNative() ? <NativeCards /> : <SmartCubeCard />}</div>
    </>
  );
}

// 動いているカメラを始め直して、変えた設定を効かせる
const restartCamera = () => {
  if (controller.store.get().camera !== "on") return;
  controller.stopCamera();
  void controller.startCamera();
};

function NativeCards() {
  const [cam, setCam] = useState(nativeCamOn());
  const [view, setView] = useState(nativeViewOn());
  const [lock, setLock] = useState(camLockDenom());
  const [live, setLive] = useState(nativeLiveMode());
  const [delay, setDelay] = useState(liveDelayMs());
  return (
    <>
      <Card title="240fps のカメラ">
        <Field label="ネイティブのカメラを使う" desc="背面カメラを 240fps で動かし、録画も 240fps で残します。映らないときはオフに">
          <Switch
            on={cam}
            onChange={(on) => {
              setNativeCamOn(on);
              setCam(on);
              restartCamera();
            }}
          />
        </Field>
        <Field label="映像を iPhone が直接映す" desc="プレイ画面の映像を、端末が忙しくても 60fps で映します。映像がおかしいときはオフに">
          <Switch
            on={view}
            onChange={(on) => {
              setNativeViewOn(on);
              setView(on);
            }}
          />
        </Field>
        <Field label="ライブの読み方" desc="計測中の 3D をどの読みで動かすか。8 本の多数決は、240fps の全部のコマを 8 本の追跡に分けて、いちばん多い答えを出します。精密解析の途中は、裏で進む解析のいまの答えを 0.3 秒遅れで出し、見失ったら多数決に切り替えます">
          <select
            value={live}
            onChange={(e) => {
              const mode = (e.target as HTMLSelectElement).value as Exclude<NativeLiveMode, "thin">;
              setNativeLiveMode(mode);
              setLive(mode);
              setDelay(liveDelayMs());
              // 動いているネイティブのカメラは始め直して効かせる
              if (controller.native) void controller.startCamera();
            }}
          >
            <option value="off">JS の読み（前の形）</option>
            <option value="team">Swift・8 本の多数決</option>
            <option value="blend">精密解析の途中＋見失ったら多数決（既定）</option>
          </select>
        </Field>
        <Field label="ライブの 3D の遅れ" desc="計測中の 3D を、決まった分だけ遅らせて流します。テンポはそのままで、飛びが減り、手を回して見せられます。0.1 秒は自分用、0.5 秒は対戦の相手側の見え方。「Swift・8 本の多数決」か「精密解析の途中」と合わせて使います。次のソルブから">
          <select
            value={String(delay)}
            onChange={(e) => {
              const ms = Number((e.target as HTMLSelectElement).value);
              setLiveDelayMs(ms);
              setDelay(ms);
            }}
          >
            <option value="0">なし</option>
            <option value="100">0.1 秒</option>
            <option value="300">0.3 秒（既定）</option>
            <option value="500">0.5 秒</option>
          </select>
        </Field>
        <Field label="カメラの固定" desc="シャッターをこの速さに、ピントと色合いをその時の値で止めます。ぶれは減り、暗い所ではざらつきます">
          <select
            value={String(lock)}
            onChange={(e) => {
              const n = Number((e.target as HTMLSelectElement).value);
              setCamLockDenom(n);
              setLock(n);
              restartCamera();
            }}
          >
            <option value="0">しない</option>
            <option value="500">1/500 秒</option>
            <option value="1000">1/1000 秒</option>
            <option value="2000">1/2000 秒</option>
          </select>
        </Field>
      </Card>
      <UploadCard />
      <Card title="撮って解析">
        <Field label="動画で試す" desc="240・120fps で撮って、そのまま解析します（写真にも保存）" group>
          <div class="btn-row">
            <button class="btn" onClick={() => controller.store.set({ screen: "analyze", analyzeTab: "free-video" })}>
              撮って解析する
            </button>
          </div>
        </Field>
      </Card>
    </>
  );
}
