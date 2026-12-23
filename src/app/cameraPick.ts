// ネイティブ版で、背面カメラをネイティブ（240fps）で開くかの判断と、開けていないときの知らせ。
// 「使うカメラ」で選んだカメラ（cameraId）が背面かは一覧の名前で分かるが、アプリを開いた直後は一覧がまだ空（iOS は一度カメラを開くまで
// 名前を教えない）。それを「背面ではない」とみなして WebView の 60fps で開き、設定がオンでも Swift の読みが使われなかった（2026-12-21 の実機）。
// そこで、選んだカメラの向きを開いたときに覚え（Settings.cameraFacing）、それもなければ「分からない」（null）を返して、開いた後に見直す
import { type Settings, facingOf } from "./settings";

type Facing = Settings["facingMode"];

/** 広角 1 倍ではないレンズの、焦点距離 ÷ 映像の長辺（JS の認識に渡す）。1 倍・分からないときは undefined（今までの仮定のまま） */
export function lensFocalOf(info: { label?: string; lens?: { zoom: number; fov: number } } | null): number | undefined {
  if (info?.lens) return info.lens.zoom === 1 || !(info.lens.fov > 1) ? undefined : 0.5 / Math.tan((info.lens.fov * Math.PI) / 360);
  return /超広角|ultra ?wide/i.test(info?.label ?? "") ? 0.4 : undefined; // WebView のカメラは画角を教えない
}

/** これから開くカメラの向き。まだ分からなければ null */
export function requestedFacing(s: Pick<Settings, "cameraId" | "facingMode" | "cameraFacing">, cameras: { id: string; label: string }[]): Facing | null {
  if (!s.cameraId) return s.facingMode;
  if (s.cameraFacing?.id === s.cameraId) return s.cameraFacing.facing;
  const label = cameras.find((c) => c.id === s.cameraId)?.label ?? "";
  // 名前から決まらなければ頼んだ向きがそのまま返る: 両方で同じ答えのときだけ、名前で決まったとみなす
  const a = facingOf({ label }, "user");
  return a === facingOf({ label }, "environment") ? a : null;
}

/** ネイティブ版の背面カメラなのに 240fps で撮れていないときの知らせ（プレイ画面に出し続ける）。撮れている・関係ないときは null */
export function nativeCameraNote(x: { app: boolean; facing: Facing; running: boolean; wanted: boolean; readOn: boolean }): string | null {
  if (!x.app || x.facing !== "environment" || x.running) return null;
  if (x.wanted) return "240fps のカメラが動いていません（60fps で撮っています）";
  // 自分でオフにしたときは、Swift で読む設定が効かないことだけ知らせる
  return x.readOn ? "ネイティブのカメラがオフなので、Swift の読みは使われません（60fps）" : null;
}
