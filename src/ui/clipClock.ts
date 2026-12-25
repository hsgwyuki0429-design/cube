/**
 * いま drawImage(video) で描かれるフレームの時刻（ソルブの ms）。requestVideoFrameCallback が知らせたフレーム（shown）から描くまでに
 * since ms たっていると、速い fps の動画では先のフレームに進んでいる（iPhone は描くときに、その時点のフレームを取り出す）。
 * fps が分からない動画は、知らせたフレームのまま
 */
export function drawnFrame(shown: number, since: number, slow: number, fps: number | null, max: number): number {
  if (!fps) return shown;
  const step = 1000 / fps;
  return shown + Math.floor(Math.min(max, Math.max(0, since)) / slow / step + 1e-6) * step;
}
