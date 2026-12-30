// P4-01c, T1558: ответил ли сервер, что он спрашивает. Первой настройки, отзыва и восстановления ключа в окне нет (D1219):
// настраивать нечего, режим выбирают в настройках окна.
import { useEffect, useRef, useState } from "react";
import type { OwnerSetupPort } from "../ports.ts";

export interface OwnerStatus {
  readonly state: "unknown" | "unasked" | "unavailable";
  retry(): void;
}

type Answer = Awaited<ReturnType<OwnerSetupPort["context"]>>;

/** Режим назван в ответе и в отказе; без него отказ — «не спросить». */
const stateOf = (answer: Answer): OwnerStatus["state"] => (answer.ok || typeof answer.confirm === "string" ? "unasked" : "unavailable");

export function useOwnerStatus(port: OwnerSetupPort | undefined): OwnerStatus {
  const [state, setState] = useState<OwnerStatus["state"]>("unknown");
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(port);
  latest.current = port;
  useEffect(() => {
    let live = true;
    const settle = (next: OwnerStatus["state"]) => {
      if (live) setState(next);
    };
    latest.current?.context().then((answer) => settle(stateOf(answer)), () => settle("unavailable"));
    return () => {
      live = false;
    };
  }, [attempt]);
  return {
    state,
    retry: () => {
      setState("unknown");
      setAttempt((n) => n + 1);
    },
  };
}
