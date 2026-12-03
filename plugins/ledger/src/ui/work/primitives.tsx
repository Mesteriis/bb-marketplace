import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { EmptyState } from "../kit/empty-state.tsx";
import { FieldGrid } from "../kit/field.tsx";
import { Button } from "../kit/button.tsx";
import type { WorkIssue } from "./types.ts";

const problemLabels: Record<string, string> = {
  forbidden: "Недостаточно прав для этой операции.",
  unauthorized: "Недостаточно прав для этой операции.",
  jira_unavailable: "Jira недоступна. Повторите попытку позже.",
  unavailable: "Сервис недоступен. Повторите попытку позже.",
};

export function describeIssue(issue: unknown) {
  const { code, message } = (typeof issue === "object" && issue !== null ? issue : {}) as WorkIssue;
  if (code && Object.hasOwn(problemLabels, code)) return problemLabels[code];
  return message || "Не удалось выполнить операцию.";
}

export function useMutation(onDone?: () => void) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();

  async function run(action: () => Promise<unknown>, success: string) {
    if (lock.current) return false;
    lock.current = true;
    setPending(true);
    setError(undefined);
    setStatus(undefined);
    try {
      await action();
      setStatus(success);
      onDone?.();
      return true;
    } catch (issue) {
      setError(describeIssue(issue));
      return false;
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return { pending, error, status, run };
}

export type Mutation = ReturnType<typeof useMutation>;

export function Feedback({ mutation }: { mutation: Mutation }) {
  return <>
    {mutation.error && <p className="lw-notice" role="alert">{mutation.error}</p>}
    <div role="status">{mutation.pending ? "Выполняется…" : mutation.status}</div>
  </>;
}

export function useRequestId() {
  const previous = useRef<{ payload: string; id: string } | null>(null);
  return {
    identify(input: object) {
      const payload = JSON.stringify(input);
      if (previous.current?.payload !== payload) previous.current = { payload, id: crypto.randomUUID() };
      return previous.current.id;
    },
    clear() { previous.current = null; },
  };
}

export function Card({ title, badge, children }: { title: string; badge?: ReactNode; children: ReactNode }) {
  return <section className="lw-card">
    <div className="lw-card-head"><h2>{title}</h2>{badge}</div>
    {children}
  </section>;
}

export function Row({ title, detail, children }: { title: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return <div className="lw-row"><div><strong>{title}</strong><small>{detail}</small></div>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <EmptyState>{children}</EmptyState>;
}

export function Form({ children, label, pending, submit, resetOnSuccess = true, rank = "primary" }: {
  children: ReactNode;
  label: string;
  /** One primary action per screen: forms inside a list of records submit with a secondary button. */
  rank?: "primary" | "secondary";
  pending: boolean;
  resetOnSuccess?: boolean;
  submit: (data: FormData) => Promise<boolean>;
}) {
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await submit(new FormData(form)) && resetOnSuccess) form.reset();
  }

  return <form onSubmit={handleSubmit}>
    <fieldset className="lw-form" disabled={pending}>
      <FieldGrid>{children}</FieldGrid>
      <div><Button rank={rank === "primary" ? "primary" : "secondary"} type="submit">{label}</Button></div>
    </fieldset>
  </form>;
}

export function value(data: FormData, key: string) {
  const field = data.get(key);
  return typeof field === "string" ? field.trim() : "";
}

export function DateLabel({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  return <time dateTime={date}>{day}.{month}.{year}</time>;
}
