// 設定のいちばん下: いま動いている版と、ネイティブ版なら最新かどうか（設定を開いたときにリリースの番号を 1 回だけ見る）
import { useEffect, useState } from "preact/hooks";
import { BUILD, RELEASE_URL, buildLabel, latestNumber } from "../app/version";
import { isNative } from "../native/highFps";

export function VersionLine() {
  const mine = isNative() ? BUILD.number : null;
  const [latest, setLatest] = useState<number | null | undefined>(undefined); // undefined = 見ている途中・null = 分からない
  useEffect(() => {
    if (mine) void latestNumber().then(setLatest);
  }, []);
  return (
    <p class="set-version">
      {buildLabel()}
      {mine !== null &&
        (latest === undefined ? (
          <span>最新か確かめています…</span>
        ) : latest === null ? (
          <span>最新か確かめられませんでした</span>
        ) : latest > mine ? (
          <a href={RELEASE_URL} target="_blank" rel="noreferrer">
            新しい版 {latest} があります
          </a>
        ) : (
          <span>{latest === mine ? "最新です" : `試しの版です（配っている最新は ${latest}）`}</span>
        ))}
    </p>
  );
}
