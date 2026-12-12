// 手順が決まったテスト動画の「手順のセット」を作る（tests/debug/lib/plans.ts。使い方は scripts/real/plans/README.md）。
//   PLAN_OUT=scripts/real/plans/bench-3.json PLAN_MD=撮る紙.md npx vitest run -c vitest.debug.config.ts tests/debug/planMake.debug.test.ts --silent=false
//   PLAN_SET=bench-3（名前。乱数の種もこれから決まる）・PLAN_KINDS=ふつう:6,速め:3,指:3
// 同じ名前・同じ配分なら同じセットになる（作り直しても変わらない）
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { type Plan, makePlan } from "./lib/plans";

const APP = "https://hsgwyuki0429-design.github.io/cube/";

export function planSheet(set: string, plans: Plan[]): string {
  const out = [`# ${set} の手順`, ""];
  for (const p of plans) {
    out.push(`## ${p.id}（${p.kind}・${p.moves} 手）`, "");
    out.push(`[アプリで開く（このスクランブル）](${APP}?scramble=${encodeURIComponent(p.scramble)})`, "");
    out.push(`スクランブル（白上・緑前）: ${p.scramble}`, "");
    out.push(`- 持ち替え: ${p.hold}（白を下に）`);
    for (const s of p.steps) out.push(`- ${s.name}: ${s.written}`);
    out.push("");
  }
  return out.join("\n");
}

it("手順のセットを作る", async () => {
  const out = process.env.PLAN_OUT;
  if (!out) return;
  const set = process.env.PLAN_SET ?? "bench-3";
  const kinds = (process.env.PLAN_KINDS ?? "ふつう:6,速め:3,指:3").split(",").map((x) => x.split(":") as [string, string]);
  let seed = [...set].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const plans: Plan[] = [];
  const used = new Set<string>();
  for (const [kind, n] of kinds)
    for (let i = 0; i < Number(n); i++) {
      const id = `${set.replace(/^bench-/, "b")}-${String(plans.length + 1).padStart(2, "0")}`;
      plans.push(await makePlan(id, kind, seed++, used));
    }
  writeFileSync(out, `${JSON.stringify({ set, app: APP, plans }, null, 1)}\n`);
  if (process.env.PLAN_MD) writeFileSync(process.env.PLAN_MD, planSheet(set, plans));
  for (const p of plans) console.log(`${p.id} ${p.kind} ${p.moves} 手  スクランブル ${p.scramble.split(" ").length} 手`);
}, 600000);
