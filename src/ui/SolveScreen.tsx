// データの画面（とプレイの画面の記録の列）から記録を開いた画面: ソルブの後のリザルト画面（src/ui/ResultScreen.tsx）と同じものを、
// 「データに戻る」つきで（次のソルブ・開発用の書き出しは出さない。ライブの認識は休ませない）。以前の「記録の詳しい画面」の代わり
import { useMemo } from "preact/hooks";
import { controller } from "../app/controller";
import { useStore } from "../app/store";
import { timerStore } from "../app/timer";
import { ResultScreen, resultData } from "./ResultScreen";

export function SolveScreen() {
  const id = useStore(controller.store, (s) => s.solveId);
  const solves = useStore(timerStore, (t) => t.solves);
  const solve = solves.find((s) => s.id === id) ?? null;
  const back = () => controller.store.set({ screen: "data" });
  const data = useMemo(
    () => (solve && solve.analysis !== "pending" ? resultData(solve) : null),
    [solve?.id, solve?.analysis, solve?.moves, solve?.scramble],
  );
  return (
    <div class="stage solve-view">
      {solve ? (
        <div class="stop-screen sp-is-result">
          <ResultScreen key={solve.id} r={solve} data={data} solves={solves} saved={{ onBack: back }} />
        </div>
      ) : (
        <p class="sv-missing">
          この記録は見つかりませんでした（削除されたかもしれません）。
          <button class="btn" onClick={back}>
            データに戻る
          </button>
        </p>
      )}
    </div>
  );
}
