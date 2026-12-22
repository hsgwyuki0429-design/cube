// リリース ios-latest の名前と本文（いま配っている版と、版ごとの変更点）を作る。.github/workflows/ios.yml から呼ぶ。
//   node scripts/ios-release.mjs 番号 前の本文のファイル 新しい本文の出力先   （名前は標準出力）
// 変更点は、前に配った版のコミット（本文の <!-- sha:… -->）から今までに main に入った PR の題名。途中で取り消された実行の分も入る
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const KEEP = 10; // 残す版の数
const [number, prevFile, outFile] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

const prev = readFileSync(prevFile, "utf8").replace(/\r/g, "");
const last = /<!-- sha:([0-9a-f]{40}) -->/.exec(prev)?.[1];
let range = ["-5"]; // 前の版が分からなければ直近の 5 つ
if (last) {
  try {
    git("merge-base", "--is-ancestor", last, "HEAD");
    range = [`${last}..HEAD`];
  } catch {
    // main の履歴にない
  }
}
const changes = git("log", "--first-parent", "--format=%s%x1f%b%x1e", ...range)
  .split("\x1e")
  .map((x) => x.trim())
  .filter(Boolean)
  .map((x) => {
    const [subject, body = ""] = x.split("\x1f");
    const pr = /^Merge pull request #(\d+)/.exec(subject)?.[1];
    return pr ? `${body.trim().split("\n")[0] || subject} (#${pr})` : subject;
  });

const at = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
const section = `## 版 ${number}（${at}）\n${(changes.length ? changes : ["中身の変更なし（作り直し）"]).map((c) => `- ${c}`).join("\n")}`;
const old = prev.split(/^(?=## 版 )/m).filter((s) => s.startsWith("## 版 ") && !s.startsWith(`## 版 ${number}（`));
const head = `<!-- sha:${git("rev-parse", "HEAD")} -->\n\`CubeVision-${number}.ipa\` を Windows の Sideloadly と無料の Apple ID で入れる（手順は docs/native.md）。入っている版は、アプリの設定のいちばん下に出る。`;
writeFileSync(outFile, `${[head, section, ...old.slice(0, KEEP - 1).map((s) => s.trim())].join("\n\n")}\n`);
console.log(`iOS 版 ${number}（${at}）`);
