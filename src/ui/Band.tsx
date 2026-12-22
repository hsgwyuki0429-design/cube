// 上の帯: どの画面でも同じ高さ（src/split.css の --band-h）。上に小さい 1 行（左の札・右）、下に大きい文字（タイム・画面の名前）とその右
type Children = preact.ComponentChildren;

export function Band({ cls = "", label, right, main, side, title, bandRef }: { cls?: string; label?: Children; right?: Children; main: Children; side?: Children; title?: boolean; bandRef?: preact.RefObject<HTMLElement | null> }) {
  return (
    <header class={`pl-band ${cls}`} ref={bandRef}>
      <div class="pl-band-top">
        <span class="pl-label">{label}</span>
        {right}
      </div>
      <div class="pl-band-row">
        {title ? <h1 class="pl-title">{main}</h1> : <div class="pl-time">{main}</div>}
        {side}
      </div>
    </header>
  );
}
