// 設定の「開発・試し用」: 書き出し・スマートキューブ・ネイティブ版の試し（ふだんは触らない）
import { useState } from "preact/hooks";
import { controller } from "../app/controller";
import { isNative } from "../native/highFps";
import { camLockDenom, nativeCamOn, nativeViewOn, setCamLockDenom, setNativeCamOn, setNativeViewOn } from "../native/nativeCamera";
import { type NativeLiveMode, jsRecOn, liveDelayMs, nativeLiveMode, nativeReadOn, setJsRecOn, setLiveDelayMs, setNativeLiveMode, setNativeReadOn } from "../native/nativeReads";
import { DetectBenchPanel } from "./DetectBenchPanel";
import { exportLiveLog } from "./liveLogExport";
import { exportRecording } from "./recordingExport";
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
        <Field label="読み取りを表示" desc="カメラの映像に、当てはめたキューブの線を重ねます。回っている層は色が変わります">
          <Toggle k="showReadings" />
        </Field>
        <Field label="別々に書き出す" desc="ライブの記録は直前 2 分（映像なし）。録画は直前のソルブで、次のソルブを始めると消えます" group>
          <div class="btn-row">
            <button class="btn" aria-label="ライブの記録を書き出す" onClick={() => void exportLiveLog()}>
              ライブの記録
            </button>
            <button class="btn" aria-label="録画を書き出す" onClick={() => void exportRecording()}>
              録画
            </button>
          </div>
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
  const [read, setRead] = useState(nativeReadOn());
  const [rec, setRec] = useState(jsRecOn());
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
        <Field label="精密解析を Swift で全部読む" desc="カメラの全フレームを Swift で読んだ結果で解きます。読めなかったときは 60fps の録画で解き直します。次のソルブから">
          <Switch
            on={read}
            onChange={(on) => {
              setNativeReadOn(on);
              setRead(on);
            }}
          />
        </Field>
        <Field label="JS の録画を止める（試し）" desc="上がオンのとき、60fps の録画を撮らずに解きます。ライブが速くなるかを比べる用。止めた後の早送りはキューブの絵になり、書き出しの映像は 240fps の方だけ。読みが途切れても解き直せません。次のソルブから">
          <Switch
            on={!rec}
            onChange={(on) => {
              setJsRecOn(!on);
              setRec(!on);
            }}
          />
        </Field>
        <Field label="ライブの読み方（試し）" desc="計測中の 3D をどの読みで動かすか。8 本の多数決は、240fps の全部のコマを 8 本の追跡に分けて、いちばん多い答えを出します。精密解析の途中は、裏で進む解析のいまの答えを 0.3 秒遅れで出し、見失ったら多数決に切り替えます">
          <select
            value={live}
            onChange={(e) => {
              const mode = (e.target as HTMLSelectElement).value as NativeLiveMode;
              setNativeLiveMode(mode);
              setLive(mode);
              setDelay(liveDelayMs());
              // 動いているネイティブのカメラは始め直して効かせる
              if (controller.native) void controller.startCamera();
            }}
          >
            <option value="off">今まで通り</option>
            <option value="thin">Swift・間引く</option>
            <option value="team">Swift・8 本の多数決</option>
            <option value="blend">精密解析の途中＋見失ったら多数決</option>
          </select>
        </Field>
        <Field label="ライブの 3D の遅れ（試し）" desc="計測中の 3D を、決まった分だけ遅らせて流します。テンポはそのままで、飛びが減り、手を回して見せられます。0.1 秒は自分用、0.5 秒は対戦の相手側の見え方。「Swift・8 本の多数決」か「精密解析の途中」と合わせて使います。次のソルブから">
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
            <option value="300">0.3 秒</option>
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
      <Card title="撮る・測る">
        <Field label="動画で試す" desc="撮って解析: 240・120fps で撮ってそのまま解析（写真にも保存）。測るモード: 同じ動画を設定ごとに比べます" group>
          <div class="btn-row">
            <button class="btn" onClick={() => controller.store.set({ screen: "analyze", analyzeTab: "free-video" })}>
              撮って解析する
            </button>
            <button class="btn" onClick={() => controller.store.set({ screen: "analyze", analyzeTab: "bench" })}>
              測るモード
            </button>
          </div>
        </Field>
        <DetectBenchPanel />
      </Card>
    </>
  );
}
