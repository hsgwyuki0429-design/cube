// Swift の読み（RefineInput.native）が途切れていないかを、同じ間の JS の録画と比べて確かめる。途切れていたら、解析の Worker は答えを出さずに
// 失敗にし、本体が録画全体で解き直す（controller.endAnalysis の again）。録画も途切れていた・録画がない（ネイティブの既定。?jsrec=1 で撮る）ときは、解き直しても
// よくならないので途切れとみなさない
export const READ_GAP_MS = 500; // 読みがこれより長く来ない（実機の 240fps では、ソルブ中いちばん長くて 21ms）
const GAP_REC_FRAMES = 10; // その間に録画がこの枚数以上ある

/** from〜to で、読みが来ていないのに録画はある、いちばん長い間（ms）。なければ 0。どちらの時刻も小さい順（ms） */
export function readGap(reads: readonly number[], rec: readonly number[], from: number, to: number): number {
  let worst = 0;
  let prev = from;
  let k = 0;
  const check = (t: number) => {
    if (t - prev > READ_GAP_MS) {
      while (k < rec.length && rec[k] <= prev) k++;
      let n = 0;
      while (k < rec.length && rec[k] < t) {
        k++;
        n++;
      }
      if (n >= GAP_REC_FRAMES) worst = Math.max(worst, t - prev);
    }
    prev = t;
  };
  for (const t of reads) if (t > prev && t <= to) check(t);
  check(Number.isFinite(to) ? to : (rec[rec.length - 1] ?? prev));
  return worst;
}
