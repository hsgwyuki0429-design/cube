// リザルト画面の 3D（実際の向き）: 記録した向き（Solve.poses。計測中のカメラから見た向き、100ms に 1 つ）をそのままなぞる。
//
// 以前は前後 ±200ms で平均し、間を直線で補間し、さらに向きを変える速さに上限を付けていた。どれも動きの形を変えるので、
// 「いくつもの動きを足し合わせた関数」のような動きに見えた（2026-12-05）。今は:
// - 読めた向きはそのまま通る（平均しない）。読み違いの飛び（前後の大半と大きく違う向き）だけ捨てる
// - 層を回している間の向きは捨てる（回っている層のマーカーに引かれて、キューブ全体が層と一緒に回ったように読める）
// - 向きの間は 3 次のエルミート曲線でつなぐ（向きの変化の速さが途切れない。100ms ごとの折れ線にならない）
// - 向きの分からない長い間（GAP_MS より長い）は、両端の速さを、その間で回る量を超えないように抑えて自然につなぐ
import { Quaternion, Vector3 } from "three";

export type PoseSample = { t: number; q: Quaternion };

// これより長く向きが分からない間は「分からない間」（両端の速さを片側だけから測り、行き過ぎないように抑える）
export const GAP_MS = 160;
// 層を回している間の向きを捨てるとき、回し始め・回し終わりからこれだけ内側だけ
const TURN_EDGE_MS = 20;

// 記録（[ms, x, y, z, w]）→ 向き。読み違いの飛び（前後 ±300ms の向きの大半と 0.7rad 以上違う向き。2〜3 つ続いても）は捨てる。
// turns: 層を回していた間（回し始め・回し終わり、記録と同じ時間軸）。その内側の向きは捨てる
export function cleanPoses(raw: number[][], turns: { s: number; t: number }[] = []): PoseSample[] {
  const ps = raw.map((p) => ({ t: p[0], q: new Quaternion(p[1], p[2], p[3], p[4]).normalize() }));
  const kept = ps.filter((p, i) => {
    let near = 0;
    let far = 0;
    for (let j = i - 1; j >= 0 && p.t - ps[j].t <= 300; j--) (ps[j].q.angleTo(p.q) > 0.7 ? far++ : near++);
    for (let j = i + 1; j < ps.length && ps[j].t - p.t <= 300; j++) (ps[j].q.angleTo(p.q) > 0.7 ? far++ : near++);
    return far <= near + 1 || far < 3;
  });
  const spans = turns.filter((m) => m.t - m.s > 2 * TURN_EDGE_MS).map((m) => [m.s + TURN_EDGE_MS, m.t - TURN_EDGE_MS]);
  const out = kept.filter((p) => !spans.some(([a, b]) => p.t > a && p.t < b));
  // 全部が回している間だった（記録が粗い）ときは捨てずに使う
  return out.length >= 2 || kept.length < 2 ? out : kept;
}

// 向き f から見た q の回転ベクトル（軸 × 角度。半球をそろえる）
function logRel(f: Quaternion, q: Quaternion): Vector3 {
  const r = f.clone().invert().multiply(q);
  if (r.w < 0) r.set(-r.x, -r.y, -r.z, -r.w);
  const s = Math.sqrt(r.x * r.x + r.y * r.y + r.z * r.z);
  if (s < 1e-9) return new Vector3();
  const angle = 2 * Math.atan2(s, r.w);
  return new Vector3(r.x, r.y, r.z).multiplyScalar(angle / s);
}

function expRel(f: Quaternion, v: Vector3): Quaternion {
  const a = v.length();
  if (a < 1e-9) return f.clone();
  return f.clone().multiply(new Quaternion().setFromAxisAngle(v.clone().divideScalar(a), a));
}

export class PoseTrack {
  constructor(readonly samples: PoseSample[]) {}

  // 向き i での速さ（rad/ms。向き f から見た回転ベクトルの変化）。向きの分からない間をまたいでは測らない
  private tangent(i: number, f: Quaternion): Vector3 {
    const ps = this.samples;
    const prev = i > 0 && ps[i].t - ps[i - 1].t <= GAP_MS ? i - 1 : i;
    const next = i + 1 < ps.length && ps[i + 1].t - ps[i].t <= GAP_MS ? i + 1 : i;
    if (prev === next) return new Vector3();
    return logRel(f, ps[next].q).sub(logRel(f, ps[prev].q)).divideScalar(ps[next].t - ps[prev].t);
  }

  // 時刻 t の向き（記録の前後は端の向きのまま）
  at(t: number): Quaternion | null {
    const ps = this.samples;
    if (!ps.length) return null;
    if (t <= ps[0].t) return ps[0].q.clone();
    const last = ps[ps.length - 1];
    if (t >= last.t) return last.q.clone();
    let lo = 0;
    let hi = ps.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ps[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = ps[lo];
    const b = ps[hi];
    const h = b.t - a.t;
    if (h <= 0) return b.q.clone();
    const rb = logRel(a.q, b.q);
    const va = this.tangent(lo, a.q).multiplyScalar(h);
    const vb = this.tangent(hi, a.q).multiplyScalar(h);
    // 分からない間: 両端の速さで回る量が、その間で回る量（少なくとも 0.3rad）を超えないように（行き過ぎて戻る動きにしない）
    if (h > GAP_MS) {
      const cap = Math.max(rb.length(), 0.3);
      if (va.length() > cap) va.setLength(cap);
      if (vb.length() > cap) vb.setLength(cap);
    }
    const u = (t - a.t) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const r = va.multiplyScalar(h10).add(rb.multiplyScalar(h01)).add(vb.multiplyScalar(h11));
    return expRel(a.q, r);
  }
}
