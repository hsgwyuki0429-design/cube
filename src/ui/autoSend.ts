// 自動で送る（ネイティブ版で送り先の鍵があるときだけ。設定の「送り先」）: 解析が終わったソルブの書き出しを、ボタンを押さなくても送る。
// - 送るもの・名前は「送る」と同じ（src/ui/bundleExport.ts）。どのソルブを送るかは src/app/sendQueue.ts
// - 待っているものは端末（IndexedDB）に置き、アプリを閉じても、つながらなくても、後で送り直す
// - 送り始めるのは計測もスクランブルもしていないときだけ。モバイル通信では送らない（1 本 100MB ほど）
// - 手で送るときと違って映ったものを見る前に上がるので、送り先が公開のリポジトリなら送らない
import { type SolveRecording, controller } from "../app/controller";
import { type SendItem, SendQueue, oddWhy } from "../app/sendQueue";
import { settingsStore } from "../app/settings";
import { createStore } from "../app/store";
import { timerStore } from "../app/timer";
import { HighFps } from "../native/highFps";
import { type UploadFile, hasToken, targetIsPrivate, uploadAvailable, uploadFiles } from "../native/upload";
import { bundleFiles, prepareBundle, sendStore, summaryOf } from "./bundleExport";

const QUIET_MS = 5000; // 止めた後・解析の後、これだけ静かなら送り始める（すぐ次を始める人の邪魔をしない）
const RETRY_MS = 60000;
const ANALYSIS_WAIT_MS = 15000;

export const autoSendStore = createStore<{ waiting: number; error: string | null }>({ waiting: 0, error: null });

const mode = () => settingsStore.get().autoSend;

// ---- 端末に置く ----

let opened: Promise<IDBDatabase> | null = null;
const db = () =>
  (opened ??= new Promise((ok, ng) => {
    const r = indexedDB.open("cubevision-send", 1);
    r.onupgradeneeded = () => void r.result.createObjectStore("items", { keyPath: "id" });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => {
      opened = null;
      ng(r.error);
    };
  }));
async function tx<T>(how: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const t = (await db()).transaction("items", how);
  return new Promise((ok, ng) => {
    const q = f(t.objectStore("items"));
    t.oncomplete = () => ok(q.result as T);
    t.onerror = t.onabort = () => ng(t.error);
  });
}

// ---- 送る ----

const quiet = () => {
  const { phase } = timerStore.get();
  return mode() !== "off" && !sendStore.get().busy && (phase === "idle" || phase === "done") && document.visibilityState === "visible";
};

async function send(item: SendItem): Promise<void> {
  if (!(await targetIsPrivate())) throw new Error("送り先が公開のリポジトリなので、自動では送りません");
  const files: UploadFile[] = [{ name: item.name, type: "video/mp4", blob: item.mp4 }];
  if (item.movName) {
    // 残した録画は 10 本で消える・記録を消すと消える。なければ MP4 だけ送る（Swift の読みは MP4 に入っている）
    const { path } = await HighFps.keptFile({ name: `${item.id}.mov` }).catch(() => ({ path: "" }));
    if (path) files.push({ name: item.movName, type: "video/quicktime", path });
  }
  sendStore.set({ busy: true, text: "自動で送っています…" });
  try {
    await uploadFiles(files, (s) => sendStore.set({ text: `自動: ${s}` }), { wifiOnly: true });
    sendStore.set({ busy: false, text: `自動で送りました${item.why.length ? `（${item.why.join("・")}）` : ""}` });
  } catch (e) {
    sendStore.set({ busy: false, text: `自動で送れませんでした。後で送り直します: ${(e as Error).message}` });
    throw e;
  }
}

const queue = new SendQueue(
  { all: () => tx("readonly", (s) => s.getAll()), put: (i) => tx("readwrite", (s) => s.put(i)), remove: (id) => tx("readwrite", (s) => s.delete(id)) },
  send,
  quiet,
  (waiting, error) => autoSendStore.set({ waiting, error: error ?? null }),
);

let timer = 0;
let failedAt = -Infinity;
autoSendStore.subscribe((s) => {
  if (s.error) failedAt = performance.now();
});
/** 静かになったら送り始める（失敗した後は 1 分あける） */
function kick(): void {
  clearTimeout(timer);
  timer = window.setTimeout(
    () => {
      void hasToken()
        .then((ok) => (ok ? queue.run() : undefined))
        .catch((e) => console.warn("自動で送れませんでした", e));
    },
    Math.max(QUIET_MS, failedAt + RETRY_MS - performance.now()),
  );
}

// ---- 解析が終わったソルブ ----

// 記録の analysis（確定・一部推定…）が決まるまで待つ（書き出しの名前と、おかしいかどうかに使う）
function analysisSettled(id: string): Promise<void> {
  const pending = () => timerStore.get().solves.find((x) => x.id === id)?.analysis === "pending";
  return new Promise((ok) => {
    let off = () => {};
    const done = () => {
      clearTimeout(limit);
      off();
      ok();
    };
    const limit = setTimeout(done, ANALYSIS_WAIT_MS);
    if (!pending()) return done();
    off = timerStore.subscribe(() => !pending() && done());
  });
}

async function consider(cap: SolveRecording): Promise<void> {
  const id = cap.live?.solveId;
  if (!id || mode() === "off" || !(await hasToken())) return;
  await analysisSettled(id);
  const why = oddWhy(summaryOf(cap));
  if (mode() === "odd" && !why.length) return;
  await prepareBundle(cap, true);
  const b = bundleFiles(cap);
  if ("error" in b) throw new Error(b.error);
  const [mp4, mov] = b.files;
  await queue.add({ id, at: Date.now(), why, name: mp4.name, mp4, ...(mov ? { movName: mov.name } : {}) });
  kick();
}

if (uploadAvailable()) {
  const before = controller.onCaptureSettled;
  controller.onCaptureSettled = (cap) => {
    before?.(cap);
    void consider(cap).catch((e) => console.warn("自動で送る用意ができませんでした", e));
  };
  let phase = timerStore.get().phase;
  timerStore.subscribe((t) => {
    if (t.phase === phase) return;
    phase = t.phase;
    if (phase === "idle" || phase === "done") kick();
    else clearTimeout(timer);
  });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && kick());
  window.addEventListener("online", kick);
  void tx<number>("readonly", (s) => s.count()).then(
    (waiting) => {
      autoSendStore.set({ waiting });
      if (waiting) kick();
    },
    () => undefined,
  );
}
