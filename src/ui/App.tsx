// 画面の骨組み: 浮いたすりガラスの下のバー（広い画面・横持ちでは左に縦に並べる）で プレイ / データ / 設定 を切り替える。
// 解析の画面（スロー動画から記録・動画を解析・ArUco）はバーから外した（2026-11）。開発用に #aruco・aruco.html・store の screen: "analyze"
// からは開ける（scripts/video-e2e.mjs）。プレイと解析は他の画面に移っても残す（計測・解析を続け、結果も消えない）
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { accentColor, baseColors } from "./accent";
import { useEffect } from "preact/hooks";
import { compareStore } from "../app/clips";
import { controller, type Screen } from "../app/controller";
import { useStore } from "../app/store";
import { settingsStore } from "../app/settings";
import { AnalyzeScreen } from "./AnalyzeScreen";
import { DataScreen } from "./DataScreen";
import { DataIcon, PlayIcon, SettingsIcon } from "./icons";
import { PlayScreen, useNavHidden } from "./PlayScreen";
import { SettingsPage } from "./SettingsPage";
import { SolveScreen } from "./SolveScreen";

const NAV: { id: Screen; label: string; icon: () => preact.JSX.Element }[] = [
  { id: "play", label: "プレイ", icon: PlayIcon },
  { id: "data", label: "データ", icon: DataIcon },
  { id: "settings", label: "設定", icon: SettingsIcon },
];

export function App() {
  const screen = useStore(controller.store, (s) => s.screen);
  const tab = useStore(controller.store, (s) => s.analyzeTab);
  const toast = useStore(controller.store, (s) => s.toast);
  // ArUco の画面は URL（#aruco）にも出す: 再読み込みで同じ画面に戻り、他の画面に移れば外す
  useEffect(() => {
    const path = location.pathname.replace(/aruco\.html$/, "");
    const want = screen === "analyze" && tab === "aruco" ? `${path}#aruco` : screen === "analyze" && tab === "bench" ? `${path}#bench` : path;
    if (location.pathname + location.hash !== want) history.replaceState(null, "", want + location.search);
  }, [screen, tab]);
  const current = screen === "solve" ? "data" : screen;
  // インスペクション・タイマーの計測中・動画と比べる画面では下のバーを隠す
  const comparing = useStore(compareStore, (s) => s.on);
  const focus = (useNavHidden() && screen === "play") || (comparing && (screen === "play" || screen === "solve"));
  const accent = useStore(settingsStore, (s) => s.accent);
  const paper = useStore(settingsStore, (s) => s.paper);
  const ink = useStore(settingsStore, (s) => s.ink);
  const c = baseColors({ paper, ink }, accent);
  // iPhone の上の時計・電池も、地の色の上で読める色に
  useEffect(() => {
    if (Capacitor.isNativePlatform()) SystemBars.setStyle({ style: c.dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => undefined);
  }, [c.dark]);
  return (
    <div
      class={`shell${focus ? " focus" : ""}${comparing ? " comparing" : ""}`}
      data-screen={screen}
      data-dark={c.dark || undefined}
      style={{ "--stage-accent": accentColor(accent), "--pl-paper": c.paper, "--pl-ink": c.ink, "--pl-on-accent": c.onAccent }}
    >
      <nav class="appnav" aria-label="画面" aria-hidden={focus || undefined}>
        {NAV.map(({ id, label, icon: Icon }) => (
          <button key={id} aria-label={label} tabIndex={focus ? -1 : undefined} aria-current={current === id ? "page" : undefined} onClick={() => controller.store.set({ screen: id })}>
            <Icon />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <main class="screen">
        <div class="screen-play" style={{ display: screen === "play" ? undefined : "none" }}>
          <PlayScreen />
        </div>
        {screen === "data" && <DataScreen />}
        {screen === "solve" && <SolveScreen />}
        <AnalyzeScreen active={screen === "analyze"} />
        {screen === "settings" && <SettingsPage />}
      </main>
      {toast && <div class="toast">{toast}</div>}
    </div>
  );
}
