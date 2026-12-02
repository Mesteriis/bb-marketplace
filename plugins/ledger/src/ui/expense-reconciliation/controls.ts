import { createElement as h, useId, useRef, useState, type ReactNode } from "react";
import "./screens.css";

export type Rows<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; rows: readonly T[] };

export function rows<T>(data: Rows<T>): readonly T[] {
  return data.status === "ready" ? data.rows : [];
}

export function listState<T>(data: Rows<T>, empty: string) {
  switch (data.status) {
    case "loading": return h("p", { role: "status" }, "Загрузка…");
    case "error": return h("p", { role: "alert" }, data.message);
    case "ready": return data.rows.length ? null : h("p", { className: "ledger-empty" }, empty);
  }
}

export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  async function run(work: () => Promise<string | void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await work();
      if (text) setMessage({ error: false, text });
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : "Действие не выполнено." });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    busy, run, clear: () => setMessage(undefined),
    feedback: message && h("p", { className: "ledger-feedback", role: message.error ? "alert" : "status" }, message.text),
  };
}

export function card(title: string, ...content: ReactNode[]) {
  return h("section", { className: "ledger-record-card" }, h("h2", null, title), ...content);
}

export function field(label: string, control: (id: string) => ReactNode) {
  return h(LabeledControl, { label, control });
}

function LabeledControl({ label, control }: { label: string; control: (id: string) => ReactNode }) {
  const id = useId();
  return h("div", { className: "ledger-record-field" },
    h("label", { htmlFor: id }, label), control(id));
}

export function minorUnits(value: string, places: number, maxDigits: number) {
  const match = /^(\d+)(?:[.,](\d+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > places) throw new Error("Проверьте точность и формат суммы.");
  const digits = (match[1] + (match[2] ?? "").padEnd(places, "0")).replace(/^0+(?=\d)/, "");
  if (digits.length > maxDigits) throw new Error("Сумма превышает допустимый предел.");
  return digits;
}

export function money(minor: string, currency: string, places = 2) {
  const value = BigInt(minor);
  const scale = 10n ** BigInt(places);
  const absolute = value < 0n ? -value : value;
  const whole = (absolute / scale).toLocaleString("ru-RU");
  const fraction = places ? "," + (absolute % scale).toString().padStart(places, "0") : "";
  return `${value < 0n ? "−" : ""}${whole}${fraction} ${currency}`;
}

export function dataValue(data: FormData, key: string) {
  return String(data.get(key) ?? "").trim();
}
