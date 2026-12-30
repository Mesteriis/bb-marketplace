// D1186: после перезапуска незавершённые запуски ждут владельца — строка на «Доске» с задачами и одна кнопка «Продолжить»
// (`effects.release` с отпечатком показанного списка). Кто не хочет продолжать — останавливает попытку у задачи.
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { SafetyPort } from "../ports.ts";
import { barrierKey, releaseBarrier, releaseStateOf } from "./hold-state.ts";
import type { SafetyOutcome } from "./safety-commands.ts";
import { SafetyReport } from "./safety-report.tsx";
import { useSafety } from "./safety-slice.tsx";
import { s1T, type S1Translator } from "./text.ts";

const SLOT = "release";

/** Список сменился: сервер ничего не снял, новый уже перечитан и показан — нужно новое нажатие. */
function Outcome({ t, outcome }: { readonly t: S1Translator; readonly outcome: SafetyOutcome | undefined }) {
  return outcome?.kind === "refused" && outcome.error?.code === "pending_changed"
    ? <p role="alert">{t("s1.continue.changed")}</p>
    : <SafetyReport t={t} outcome={outcome} />;
}

export function HeldLaunches({ safety, diagnostics, t = s1T }: { readonly safety: SafetyPort; readonly diagnostics: unknown; readonly t?: S1Translator }) {
  const unasked = useConfirmFree();
  const { commands, settled } = useSafety(safety);
  const state = releaseStateOf(diagnostics);
  if (!unasked || state === null || state.hold.heldIds.length === 0) return null;
  const { bootId, hold } = state;
  const barrier = releaseBarrier(diagnostics);
  const outcome = settled.outcomes.get(SLOT);
  const sending = outcome?.kind === "sending";
  const resume = () => {
    const input = { bootId, pendingHash: hold.heldHash };
    commands!.send(SLOT, input, (id) => safety.release(input, id));
  };
  return (
    <div data-part="held-launches" style={{ margin: "8px 12px" }}>
      <p>{t("s1.continue.line", { count: hold.heldIds.length })}</p>
      {hold.tasks.length === 0 ? null : <ul>{hold.tasks.map(({ taskId, title }) => <li key={taskId}>{title}</li>)}</ul>}
      {barrier === null
        ? <button type="button" aria-disabled={sending} onClick={() => { if (!sending) resume(); }}>{t("s1.continue.button")}</button>
        : <p role="status">{t(barrierKey(barrier, unasked))}</p>}
      <Outcome t={t} outcome={outcome} />
    </div>
  );
}
