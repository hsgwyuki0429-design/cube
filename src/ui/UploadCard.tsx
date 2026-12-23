// 設定画面の「送り先」（開発・試し用の画面・ネイティブ版だけ）: 開発用の書き出しを iPhone からワンタップで GitHub のリリースに送るための鍵と送り先（src/native/upload.ts）。
// 鍵は端末のキーチェーンに入れる（画面には末尾も出さない）。作り方は docs/native.md の「ワンタップで送る」
import { useEffect, useState } from "preact/hooks";
import { settingsStore, updateSettings } from "../app/settings";
import { useStore } from "../app/store";
import { autoSendStore } from "./autoSend";
import { hasToken, setToken, setUploadTarget, uploadTarget } from "../native/upload";

export function UploadCard() {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [token, setTok] = useState("");
  const [target, setTarget] = useState(uploadTarget());
  const [msg, setMsg] = useState<string | null>(null);
  const auto = useStore(settingsStore, (s) => s.autoSend);
  const queue = useStore(autoSendStore, (s) => s);
  useEffect(() => {
    void hasToken().then(setSaved, () => setSaved(false));
  }, []);
  const save = async (value: string) => {
    try {
      await setToken(value);
      setTok("");
      setSaved(!!value.trim());
      setMsg(value.trim() ? "鍵をキーチェーンに入れました" : "鍵を消しました");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <section class="card">
      <h3 class="card-head">送り先</h3>
      <div class="card-body">
        <p class="desc">
          鍵を入れると、止めた後の画面の「書き出す」の隣に「送る」が出て、書き出しを 1 回で GitHub のリリースに送れます。鍵は GitHub の「細かい権限のトークン」（このリポジトリだけ・Contents の読み書きだけ）。{saved === null ? "" : saved ? "鍵は入っています。" : "鍵はまだありません。"}
        </p>
        <div class="form">
          <label class="field">
            <span>自動で送る</span>
            <span>
              <select value={auto} onChange={(e) => updateSettings({ autoSend: (e.target as HTMLSelectElement).value as typeof auto })}>
                <option value="off">しない</option>
                <option value="odd">おかしいソルブだけ</option>
                <option value="all">全部</option>
              </select>
            </span>
            <span class="desc">
              おかしい = 深い解き直しになった・待ちが 10 秒以上・確定しなかった。Wi-Fi のときだけ、計測していない間に送ります。送り先が公開のリポジトリなら送りません。
              {queue.waiting > 0 && ` 送るのを待っているもの ${queue.waiting} 本。`}
              {queue.error && ` 前の失敗: ${queue.error}`}
            </span>
          </label>
          <label class="field">
            <span>リポジトリ</span>
            <span>
              <input
                type="text"
                value={target.repo}
                onChange={(e) => {
                  const t = { ...target, repo: (e.target as HTMLInputElement).value.trim() };
                  setTarget(t);
                  setUploadTarget(t);
                }}
              />
            </span>
          </label>
          <label class="field">
            <span>リリースのタグ</span>
            <span>
              <input
                type="text"
                value={target.tag}
                onChange={(e) => {
                  const t = { ...target, tag: (e.target as HTMLInputElement).value.trim() };
                  setTarget(t);
                  setUploadTarget(t);
                }}
              />
            </span>
            <span class="desc">なければ作ります。ソルブを撮る日ごとに変えると、手元で取りやすい（例 smartcube-1）</span>
          </label>
          <label class="field">
            <span>鍵（トークン）</span>
            <span>
              <input type="password" autocomplete="off" placeholder={saved ? "入っています（入れ直すときだけ）" : "github_pat_…"} value={token} onInput={(e) => setTok((e.target as HTMLInputElement).value)} />
            </span>
          </label>
        </div>
        {msg && <p class="small" style={{ margin: "8px 0" }}>{msg}</p>}
        <div class="btn-row">
          <button class="btn" disabled={!token.trim()} onClick={() => void save(token)}>
            鍵を入れる
          </button>
          {saved && (
            <button class="btn" onClick={() => void save("")}>
              鍵を消す
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
