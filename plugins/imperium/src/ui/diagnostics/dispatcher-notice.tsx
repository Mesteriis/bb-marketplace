import { useEffect, useState } from "react";
import type { DispatcherCause } from "../../core/application/view/diagnostics-read.ts";
import { fieldsOf } from "./text.ts";

const REASONS: Readonly<Record<DispatcherCause, string>> = {
  pass_hung: "Проход не завершился.",
  pass_failed: "Ошибки при обработке повторяются.",
  pass_missing: "Очередной проход не начался.",
  commands: "Очередь команд не продвигается.",
  signals: "Очередь сигналов не продвигается.",
  storage: "База недоступна для чтения или записи.",
  bb: "BB не отвечает.",
};

function Notice({ reason, minutes }: { readonly reason: string; readonly minutes: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsed((value) => value + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <p role="status" data-part="dispatcher-notice" style={{ margin: "8px 12px" }}>
    Диспетчер не отвечает {minutes + elapsed} мин. {reason} Перезагрузите плагин.
  </p>;
}

export function DispatcherNotice({ diagnostics }: { readonly diagnostics: unknown }) {
  const dispatcher = fieldsOf(fieldsOf(diagnostics)?.["dispatcher"]);
  const alert = fieldsOf(dispatcher?.["alert"]);
  const cause = alert?.["cause"];
  const minutes = alert?.["minutes"];
  if (typeof cause !== "string" || !Object.hasOwn(REASONS, cause) || typeof minutes !== "number") return null;
  return <Notice key={`${cause}:${String(alert?.["since"])}:${minutes}`} reason={REASONS[cause as DispatcherCause]} minutes={minutes} />;
}
