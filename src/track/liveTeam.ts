// ソルブ中のライブの状態の推定（LiveState）を 8 本並べ、多数決で 3D に出す状態を決める（?nativelive=team。Swift の 240fps の読みを全部使う）。
// フレームを TURNS 組に 1 枚ずつ順番に配り、組ごとに「層が回っていないフレームだけ」と「回っているフレームも」の 2 本で追う。1 本に届くのは
// 60 枚/秒ほどで LiveState の設定はそのまま使える。いちばん多い状態の 1 本（leader）を出し、多数と RESEED_MS 違い続けたものは leader の仮説に
// 合わせ直す（docs/history.md の「ライブを Swift の 240fps で動かす下調べ」）
import type { LiveState } from "./liveState";
import type { SightFrame } from "./sight";

const TURNS = 4;
const RESEED_MS = 150;

interface Member {
  live: LiveState;
  turning: boolean; // 層が回っているフレームも使う
  key: string; // 今の状態
  oddAt: number; // 多数と違い始めた時刻（-1 = 同じ）
}

export class LiveTeam {
  readonly stats = { frames: 0, reseeds: 0, leads: 0 }; // 調査用: 配ったフレーム・合わせ直した回数・出す 1 本が替わった回数
  private readonly members: Member[];
  private lead = 0;
  private n = 0;

  constructor(make: () => LiveState) {
    this.members = Array.from({ length: TURNS * 2 }, (_, i) => {
      const live = make();
      return { live, turning: i >= TURNS, key: keyOf(live), oddAt: -1 };
    });
  }

  get leader(): LiveState {
    return this.members[this.lead].live;
  }

  /** 1 フレーム（撮った順。何も見えなければ sight なし）。turning = 当てはめが層の回転を見ている */
  push(t: number, sight: SightFrame | undefined, turning: boolean): void {
    const turn = this.n++ % TURNS;
    if (!sight?.faces.length) return;
    let used = false;
    for (let i = turn; i < this.members.length; i += TURNS) {
      const m = this.members[i];
      if (turning && !m.turning) continue;
      m.live.pushSight(sight);
      m.key = keyOf(m.live);
      used = true;
    }
    if (!used) return;
    this.stats.frames++;
    this.elect(t);
  }

  private elect(t: number): void {
    const votes = new Map<string, number>();
    for (const m of this.members) votes.set(m.key, (votes.get(m.key) ?? 0) + 1);
    const most = Math.max(...votes.values());
    // 同じ数なら今のまま
    if (votes.get(this.members[this.lead].key)! < most) {
      this.lead = this.members.findIndex((m) => votes.get(m.key) === most);
      this.stats.leads++;
    }
    const top = this.members[this.lead];
    for (const m of this.members) {
      if (m.key === top.key || most * 2 < this.members.length) {
        m.oddAt = -1;
        continue;
      }
      if (m.oddAt < 0) m.oddAt = t;
      if (t - m.oddAt < RESEED_MS) continue;
      m.live.follow(top.live);
      m.key = keyOf(m.live);
      m.oddAt = -1;
      this.stats.reseeds++;
    }
  }
}

const keyOf = (l: LiveState): string => l.display().join("");
