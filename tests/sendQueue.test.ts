// 自動で送る（src/app/sendQueue.ts）: おかしいソルブの見分け・1 本ずつ送る・失敗したら残して後で送り直す
import { describe, expect, it } from "vitest";
import { QUEUE_KEEP, type SendItem, SendQueue, type SendStore, oddWhy } from "../src/app/sendQueue";

const memory = () => {
  const m = new Map<string, SendItem>();
  const store: SendStore = { all: async () => [...m.values()], put: async (i) => void m.set(i.id, i), remove: async (id) => void m.delete(id) };
  return { m, store };
};
const item = (id: string, at: number): SendItem => ({ id, at, why: [], name: `${id}.mp4`, mp4: new Blob(["x"]) });

describe("sendQueue", () => {
  it("深い解き直し・確定しない・長い待ちだけをおかしいとする", () => {
    expect(oddWhy({ analysis: "done", stage: "first", waitMs: 2500 })).toEqual([]);
    expect(oddWhy({ analysis: "done", stage: "deep", waitMs: 32000 })).toEqual(["深い解き直し", "待ち 32 秒"]);
    expect(oddWhy({ analysis: "partial", stage: "deep-tried" })).toEqual(["深い解き直し", "一部推定"]);
    expect(oddWhy({ analysis: "failed", error: "止まった" })).toEqual(["解析の失敗"]);
  });

  it("失敗したら残し、次は別のものから送る。送れたら消す", async () => {
    const { m, store } = memory();
    const sent: string[] = [];
    let bad = true;
    const q = new SendQueue(store, async (i) => {
      if (bad && i.id === "a") throw new Error("つながらない");
      sent.push(i.id);
    }, () => true);
    await q.add(item("a", 1));
    await q.add(item("b", 2));
    await q.run();
    expect(sent).toEqual([]);
    expect(m.size).toBe(2);
    bad = false;
    await q.run();
    expect(sent).toEqual(["b", "a"]);
    expect(m.size).toBe(0);
  });

  it("計測中は送り始めない・同時に呼んでも 2 回送らない・待たせる本数を限る", async () => {
    const { m, store } = memory();
    const sent: string[] = [];
    let quiet = false;
    const q = new SendQueue(store, async (i) => void sent.push(i.id), () => quiet);
    for (let k = 0; k < QUEUE_KEEP + 2; k++) await q.add(item(`s${k}`, k));
    expect(m.size).toBe(QUEUE_KEEP);
    await q.run();
    expect(sent).toEqual([]);
    quiet = true;
    await Promise.all([q.run(), q.run()]);
    expect(sent).toEqual(["s2", "s3", "s4", "s5", "s6"]);
  });
});
