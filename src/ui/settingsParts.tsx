// 設定の画面の部品: 囲み・1 行（ラベル | 選ぶもの、下に小さい説明）・スイッチ・横に並べた選択・奥の画面への行
import { type Settings, settingsStore, updateSettings } from "../app/settings";
import { useStore } from "../app/store";

type Children = preact.ComponentChildren;

export function Card(props: { title: string; children: Children }) {
  return (
    <section class="card">
      <h3 class="card-head">{props.title}</h3>
      <div class="card-body form">{props.children}</div>
    </section>
  );
}

// group: ボタンが並ぶ行（label で囲むと、文字を押したときに最初のボタンが押される）
export function Field(props: { label: string; desc?: string; group?: boolean; children: Children }) {
  const Row = props.group ? "div" : "label";
  return (
    <Row class="field">
      <span>{props.label}</span>
      <span>{props.children}</span>
      {props.desc && <span class="desc">{props.desc}</span>}
    </Row>
  );
}

export function Switch(props: { on: boolean; onChange: (on: boolean) => void }) {
  return <input type="checkbox" role="switch" checked={props.on} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />;
}

export function Toggle<K extends keyof Settings>({ k }: { k: K }) {
  const v = useStore(settingsStore, (s) => s[k]);
  return <Switch on={!!v} onChange={(on) => updateSettings({ [k]: on } as Partial<Settings>)} />;
}

export function Segments<K extends keyof Settings>(props: { k: K; options: [Settings[K], string][] }) {
  const v = useStore(settingsStore, (s) => s[props.k]);
  return (
    <div class="set-seg">
      {props.options.map(([o, label]) => (
        <button key={String(o)} aria-pressed={v === o} onClick={() => updateSettings({ [props.k]: o } as Partial<Settings>)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function SettingsLink(props: { label: string; note?: string; onClick: () => void }) {
  return (
    <button onClick={props.onClick}>
      <span>{props.label}</span>
      {props.note && <small>{props.note}</small>}
      <b aria-hidden="true">→</b>
    </button>
  );
}
