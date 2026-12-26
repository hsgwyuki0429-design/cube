// 設定の「開発・試し用」: 書き出し・スマートキューブ・ネイティブ版の試し（ふだんは触らない）
import { useState } from "preact/hooks";
import { LIGHTS, type Light, SHOTS, type Shot, TRIAL_LOOKS, TRIAL_SOLVES, type TrialRow, camTrial, chosenLook, lookLabel, lookName, lookParts, setChosenLook, setTrialOn, trialTable } from "../app/camLook";
import { SMALL_DESIGNS, chosenSticker, designOf, setChosenSticker } from "../aruco/design";
import { controller } from "../app/controller";
import { isNative } from "../native/highFps";
import { nativeCamOn, nativeViewOn, setNativeCamOn, setNativeViewOn } from "../native/nativeCamera";
import { type NativeLiveMode, liveDelayMs, nativeLiveMode, setLiveDelayMs, setNativeLiveMode } from "../native/nativeReads";
import { Card, Field, Switch, Toggle } from "./settingsParts";
import { PlaceLearn } from "./PlaceLearn";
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
        <Field label="読み取りを表示" desc="カメラの映像に、キューブの線と、読めたマスの色の点を重ねます。回っている層は線の色が変わります">
          <Toggle k="showReadings" />
        </Field>
      </Card>
      <StickerCard />
      {isNative() && <SmartCubeCard />}
      </div>
      <div class="set-col">{isNative() ? <NativeCards /> : <SmartCubeCard />}</div>
    </>
  );
}

// 小さいシールの試し（src/aruco/design.ts の SMALL_MM）。貼ったシールと違う大きさを選ぶと、キューブの置き方がずれて読めなくなる
function StickerCard() {
  const [size, setSize] = useState(chosenSticker());
  return (
    <Card title="シール">
      <Field label="シールの大きさ" desc="貼ったシールの、黒い枠の外側の一辺に合わせます。小さいシール（枠の外に余白なし）を試すとき用です。ふだんは今のシールのままに">
        <select
          value={size}
          onChange={(e) => {
            const key = (e.target as HTMLSelectElement).value;
            setChosenSticker(key);
            setSize(key);
            controller.applyStickers();
            restartCamera();
          }}
        >
          <option value="standard">今のシール（13.4mm）</option>
          {SMALL_DESIGNS.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label}
            </option>
          ))}
        </select>
      </Field>
      {isNative() &&
        (designOf(size).bare ? (
          // 枠のない模様は決まった向きの見本とだけ比べるので（PatternRead.swift）、貼った角度を覚えられない
          <Field group label="貼った位置を覚える" desc="枠なしのシールでは、まだ使えません。決まりの向きで、マスの真ん中にまっすぐ貼ってください（傾き 10°・ずれ 1mm くらいまでは、そのままで読める見込みです）">
            {null}
          </Field>
        ) : (
          <PlaceLearn key={size} />
        ))}
    </Card>
  );
}

// 動いているカメラを始め直して、変えた設定を効かせる
const restartCamera = () => {
  if (controller.store.get().camera !== "on") return;
  controller.stopCamera();
  void controller.startCamera();
};

const trialText = (rows: TrialRow[]): string =>
  rows.length ? `。${rows.length} / ${TRIAL_SOLVES} 本済み。1 枚に読めたマスの数: ${trialTable(rows).map((r) => `${lookLabel(r.look)} ${r.markers.toFixed(1)}`).join("・")}` : "";

function NativeCards() {
  const [cam, setCam] = useState(nativeCamOn());
  const [view, setView] = useState(nativeViewOn());
  const [look, setLook] = useState(lookParts(chosenLook()));
  const pickLook = (shot: Shot, light: Light) => {
    setChosenLook(lookName(shot, light));
    setLook({ shot, light });
  };
  const [trial, setTrial] = useState(camTrial());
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
        <Field label="カメラのシャッター" desc="ふだんは自動のままに。短いほどブレが減りますが、暗い部屋では青と緑が読みにくくなります（ライトと組み合わせられます）">
          <select value={look.shot} disabled={trial.on} onChange={(e) => pickLook((e.target as HTMLSelectElement).value as Shot, look.light)}>
            {Object.entries(SHOTS).map(([k, s]) => (
              <option key={k} value={k}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="カメラのライト" desc="インスペクションから止めるまで点きます。強いほど照り返しと熱が増え、iPhone が熱いと点かないことがあります">
          <select value={look.light} disabled={trial.on} onChange={(e) => pickLook(look.shot, (e.target as HTMLSelectElement).value as Light)}>
            {Object.entries(LIGHTS).map(([k, l]) => (
              <option key={k} value={k}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="撮り方を自動で比べる" desc={`オンにして、いつも通り ${TRIAL_SOLVES} 本解くだけです。ソルブごとに撮り方（${TRIAL_LOOKS.map(lookLabel).join("・")}）を順番に替え、どれだけ読めたかを残します。終わると自動に戻ります${trialText(trial.rows)}`}>
          <Switch
            on={trial.on}
            onChange={(on) => {
              setTrialOn(on);
              setTrial(camTrial());
            }}
          />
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
