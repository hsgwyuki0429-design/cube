// 設定の「使い方」（奥の画面）
import { Card } from "./settingsParts";

export function HelpPage() {
  return (
    <>
      <div class="set-col">
      <Card title="ステッカーを貼る">
      <ul>
        <li>
          マーカーを 1 個ずつ入れた 54 種類のステッカーを使います。印刷用 PDF は <code>docs/stickers/cubevision_unique54_designs.pdf</code> の 2 ページ目。位置と向きも決まっているので、図のとおりに貼ってください。
        </li>
        <li>指がマーカーにかかると、そのマスは読めません。</li>
      </ul>
      </Card>
      <Card title="カメラを置く">
      <ul>
        <li>
          <b>斜め上 45° くらい</b>に置き、正面と上面の <b>2 面</b>が映るようにします。真上や真正面に近いと 1 面しか映りません。ソルブの後、リザルト画面の下に「あと何度」と出ます。
        </li>
        <li>
          <b>明るい場所で、近めに</b>。暗いと速い回転がぶれて読めません。強い反射や逆光は避けてください。
        </li>
      </ul>
      </Card>
      <Card title="始める">
      <ul>
        <li>揃ったキューブなら「揃った状態から開始」。崩れていれば「6面スキャン」で 1 面ずつ見せます。</li>
      </ul>
      </Card>
      </div>
      <div class="set-col">
      <Card title="計る">
      <ul>
        <li>出てくるスクランブル（白が上・緑が前）のとおりに崩すと、インスペクションに入ります。間違えたら、戻す手が先頭に出ます。</li>
        <li>最初の 1 手で始まり、揃うと止まります。インスペクション中に持ち替えて見回しても始まりません。</li>
        <li>
          <b>止めるときは、揃えたキューブを 2 面以上見せてください</b>。1 面だけでは止まらないことがあります。
        </li>
        <li>止めた直後のタイムは速報値です。録画を解析し直して、タイムと手順が確定します。</li>
        <li>「データ」の履歴を押すと、3D の再生と区間ごとのタイムが見られます。</li>
      </ul>
      </Card>
      <Card title="GAN タイマー">
      <ul>
        <li>Bluetooth に対応したブラウザ（PC の Chrome、iPhone は Bluefy など）で開くと、設定に「GAN タイマー」が出ます。</li>
      </ul>
      </Card>
      <Card title="知っておくこと">
      <ul>
        <li>処理は端末の中だけで行います。映像は、開発用の書き出しで自分で送らない限り、外に出ません。</li>
        <li>3x3 専用です。解析には WebCodecs に対応したブラウザ（Chrome・Edge・Safari 16.4 以降など）が必要です。</li>
      </ul>
      </Card>
      <Card title="オープンソース">
      <ul class="oss">
        <li>cubing.js（MPL-2.0 / GPL-3.0）・OpenCV.js（Apache-2.0）・three.js（MIT）・Preact（MIT）・mp4box.js（BSD-3-Clause）</li>
        <li>追跡のビームサーチは AllefDouglasDev/rubik-cube（MIT）を参考にしています</li>
      </ul>
      </Card>
      </div>
    </>
  );
}
