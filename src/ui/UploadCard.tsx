// 設定画面の「送り先（開発用・ネイティブ版）」: 開発用の書き出しを iPhone からワンタップで GitHub のリリースに送るための鍵と送り先（src/native/upload.ts）。
// 鍵は端末のキーチェーンに入れる（画面には末尾も出さない）。作り方は docs/native.md の「ワンタップで送る」
import { useEffect, useState } from "preact/hooks";
import { hasToken, setToken, setUploadTarget, uploadTarget } from "../native/upload";

export function UploadCard() {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [token, setTok] = useState("");
  const [target, setTarget] = useState(uploadTarget());
  const [msg, setMsg] = useState<string | null>(null);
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
    <div class="card" style={{ marginTop: 12 }}>
      <div class="card-head">送り先（開発用）</div>
      <div class="card-body">
        <p class="small muted" style={{ margin: "0 0 10px" }}>
          鍵を入れると、止めた後の画面に「送る」が出て、書き出し（録画・240fps の録画・ライブの記録・解析の結果・スマートキューブの記録）を 1 回で GitHub のリリースに送ります。鍵は GitHub の「細かい権限のトークン」（このリポジトリだけ・Contents の読み書きだけ）。{saved === null ? "" : saved ? "鍵は入っています。" : "鍵はまだありません。"}
        </p>
        <div class="form">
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
    </div>
  );
}
