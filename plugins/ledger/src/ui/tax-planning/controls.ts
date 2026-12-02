import { createElement as h, useId, useRef, useState, type ReactNode } from "react";
import { minor, type Profile, type Scenario } from "../../core/tax-planning/model.ts";

const regimeNames: Record<Profile["regime"]["rule"], string> = {
  "irpf-direct": "IRPF · прямая оценка",
  "irpf-modules": "IRPF · расчёт по модулям",
  "irpf-aeat": "IRPF · расчёт AEAT",
  "irpf-annual": "IRPF · годовой расчёт",
  "vat-general": "IVA · общий режим",
  "vat-cash": "IVA · кассовый режим",
  "vat-group": "IVA · группа",
  "vat-annual": "IVA · годовой режим",
  "vat-simplified": "IVA · упрощённый режим",
};

const territories = { common: "общая территория", foral: "форальный режим", "outside-tai": "вне территории IVA", unknown: "территория не уточнена" };

export function profileLabel({ regime, id }: Profile) {
  const cadence = "cadence" in regime ? regime.cadence === "monthly" ? " · ежемесячно" : " · ежеквартально" : "";
  const method = "method" in regime ? regime.method === "normal" ? " · обычная" : " · упрощённая" : "";
  return `${regimeNames[regime.rule]}${cadence}${method} · ${territories[regime.territory]} · ${id}`;
}

export function acceptsScenario(scenario: Scenario, profile: Profile, component?: "advance" | "balance") {
  const { rule } = profile.regime;
  return (rule === "irpf-direct" || scenario.incomeDeltaMinor === undefined && scenario.expenseDeltaMinor === undefined)
    && (rule === "vat-general" || rule === "vat-annual" && component === "balance" || scenario.vatEntries === undefined)
    && (rule === "vat-cash" || scenario.cashEntries === undefined);
}

export function money(value?: string | null) {
  if (value == null) return "Нет данных";
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? "−" : ""}${(absolute / 100n).toLocaleString("ru-RU")},${(absolute % 100n).toString().padStart(2, "0")} €`;
}

export function field(label: string, control: (id: string) => ReactNode) {
  return h(LabeledField, { label, control });
}

function LabeledField({ label, control }: { label: string; control: (id: string) => ReactNode }) {
  const id = useId();
  return h("div", { className: "ledger-tax-field" }, h("label", { htmlFor: id }, label), control(id));
}

export function option(value: string, label: string) {
  return h("option", { value, key: value }, label);
}

export function fieldValue(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export function euroMinor(text: string) {
  const match = /^([+-]?)(\d{1,30})(?:[.,](\d{1,2}))?$/.exec(text);
  if (!match) throw new Error("Укажите сумму в евро с точностью до двух знаков после запятой.");
  const amount = BigInt(match[2] + (match[3] ?? "").padEnd(2, "0"));
  const value = (match[1] === "-" ? -amount : amount).toString();
  if (!minor.safeParse(value).success) throw new Error("Сумма превышает допустимый предел.");
  return value;
}

export function useAction() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>();
  async function run(work: () => Promise<string | void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const message = await work();
      if (message) setFeedback({ error: false, message });
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : "Действие не выполнено." });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {
    busy, run,
    feedback: feedback && h("p", { role: feedback.error ? "alert" : "status" }, feedback.message),
  };
}

/** Keep an idempotency key across retries of the same write until it succeeds. */
export function useWriteId(newId: () => string) {
  const previous = useRef<{ key: string; id: string } | null>(null);
  return {
    idFor(input: object) {
      const key = JSON.stringify(input);
      if (previous.current?.key !== key) previous.current = { key, id: newId() };
      return previous.current.id;
    },
    clear() { previous.current = null; },
  };
}
