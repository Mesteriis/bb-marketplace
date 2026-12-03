import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "../../../ui/kit/button.tsx";
import { Field } from "../../../ui/kit/field.tsx";

interface AccessFormProps {
  native?: boolean;
  pending: boolean;
  trusted?: boolean;
  retrySeconds: number;
  message: string;
  onUnlock: (credential: string) => void;
}

export function AccessForm({ native, pending, trusted, retrySeconds, message, onUnlock }: AccessFormProps) {
  const [wasLimited, setWasLimited] = useState(false);
  const limited = retrySeconds > 0;
  useEffect(() => { if (limited) setWasLimited(true); }, [limited]);
  const credential = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (!pending) credential.current?.focus();
  }, [pending]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || retrySeconds > 0) return;
    const value = credential.current?.value.trim();
    event.currentTarget.reset();
    if (trusted || value) onUnlock(value ?? "");
  }

  return h("main", { className: native
    ? "ledger-theme ledger-access grid bg-background text-foreground"
    : "ledger-shell ledger-access" },
    h("form", { className: "ledger-access-card", onSubmit: submit, "aria-busy": pending },
      h("h1", null, "Макош Расчёты"),
      !trusted && h(Field, { label: "Ключ доступа", children: (control: { id: string }) => h("input", { ...control, ref: credential, type: "password",
        required: true, autoComplete: "off", disabled: pending, spellCheck: false }) }),
      h("p", { role: "alert", className: "ledger-access-message" }, message),
      h(Button, { rank: "primary", type: "submit", disabled: pending || retrySeconds > 0 },
        trusted ? (pending ? "Вход в Ledger…" : "Открыть Ledger") : (pending ? "Проверка ключа…" : "Войти")),
      h("p", { role: "status" }, limited ? "Повторный вход временно недоступен."
        : wasLimited ? "Повторный вход доступен." : ""),
      limited && h("p", null, `Повторный вход через ${retrySeconds} с.`),
    ),
  );
}
