import { createElement as h, useRef, useState, type FormEvent } from "react";
import { archiveInput, type ArchiveInput, type ArchiveRecord } from "../../core/tax-archive/model.ts";
import { dataValue, field, minorUnits } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";

const externalPackage = "#external";

const kinds = [
  ["declaration", "Декларация"], ["submission", "Квитанция о подаче"],
  ["payment", "Квитанция об оплате"], ["request", "Запрос налоговой"],
] as const;
type Kind = typeof kinds[number][0];
type RecordOf<K> = Extract<ArchiveRecord, { kind: K }>;

interface Props {
  periodId: string;
  documents: readonly RecordOf<"document">[];
  declarations: readonly RecordOf<"declaration">[];
  packages: readonly RecordOf<"package">[];
  busy: boolean;
  newRecordId: () => string;
  onSave: (event: FormEvent<HTMLFormElement>, value: ArchiveInput, onSaved: () => void) => void;
}

export function ArchiveForm({ periodId, documents, declarations, packages, busy, newRecordId, onSave }: Props) {
  const pendingId = useRef<string | null>(null);
  const [kind, setKind] = useState<Kind>("declaration");
  const [declarationId, setDeclaration] = useState("");
  const [error, setError] = useState("");
  const matchingPackages = packages.filter(item => item.declarationId === declarationId);
  const needsDeclaration = kind === "submission" || kind === "payment";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const data = new FormData(event.currentTarget);
    const get = (name: string) => dataValue(data, name);
    try {
      const base = { id: pendingId.current ??= newRecordId(), periodId, documentId: get("document") };
      let input: unknown;
      switch (kind) {
        case "declaration": input = { ...base, kind, model: get("model"), formVersion: get("formVersion"),
          filingYear: Number(get("year")), filingDueOn: get("filingDueOn") || null,
          directDebitDueOn: get("directDebitDueOn") || null, deadlineSource: get("deadlineSource") || null };
          break;
        case "request": input = { ...base, kind, receivedOn: get("receivedOn"), dueOn: get("dueOn") || null, reference: get("reference") };
          break;
        case "submission": input = { ...base, kind, declarationId, packageId: get("package") === externalPackage ? null : get("package"),
          submittedAt: new Date(get("submittedAt") + "Z").toISOString(), channel: get("channel"), reference: get("reference") };
          break;
        case "payment": input = { ...base, kind, declarationId, paidOn: get("paidOn"),
          minor: minorUnits(get("amount"), 2, 30), reference: get("reference") };
          break;
      }
      const result = archiveInput.safeParse(input);
      if (!result.success) {
        const reason = result.error.issues.find(issue => issue.code === "custom");
        setError(reason?.message ?? "Проверьте реквизиты записи и даты.");
        return;
      }
      onSave(event, result.data, () => {
        pendingId.current = null;
        setDeclaration("");
      });
    } catch (problem) {
      setError(problem instanceof Error && !(problem instanceof RangeError) ? problem.message : "Проверьте дату и время.");
    }
  }

  return h("form", { onSubmit: submit, className: "ledger-tax-archive-form", "aria-label": "Новая запись архива AEAT" },
    h("fieldset", { disabled: busy },
      field("Тип записи", id => h("select", { id, value: kind, onChange: (event: { target: HTMLSelectElement }) => {
        const next = kinds.find(([value]) => value === event.target.value);
        if (!next) return;
        setKind(next[0]);
        setDeclaration("");
        setError("");
      } }, kinds.map(([value, name]) => h("option", { value, key: value }, name)))),
      select("Документ", "document", documents.map(item => [item.id, item.name])),
      !documents.length && h("p", null, "Добавьте документ за выбранный период через раздел документов."),
      needsDeclaration && select("Декларация", "declaration", declarations.map(item => [item.id, `Modelo ${item.model} · ${item.formVersion}`]),
        { value: declarationId, onChange: event => setDeclaration(event.target.value) }),
      kind === "declaration" && h("div", { key: kind, className: "ledger-field-grid" },
        input("Modelo", "model", "text", true, { pattern: "[0-9]{3}" }),
        input("Версия формы", "formVersion"), input("Год подачи", "year", "number", true, { min: 1, max: 9999 }),
        input("Срок подачи", "filingDueOn", "date", false), input("Срок domiciliación", "directDebitDueOn", "date", false),
        input("Источник сроков", "deadlineSource", "text", false)),
      kind === "submission" && h("div", { key: kind, className: "ledger-field-grid" },
        h("div", { key: declarationId }, select("Версия пакета", "package", [
          ...matchingPackages.map(item => [item.id, `Версия ${item.version} · ${item.name}`] as const),
          [externalPackage, "Квитанция без локального пакета"],
        ])),
        input("Дата и время подачи (UTC)", "submittedAt", "datetime-local"),
        input("Канал", "channel"), input("Номер подтверждения", "reference")),
      kind === "payment" && h("div", { key: kind, className: "ledger-field-grid" },
        input("Дата оплаты", "paidOn", "date"), input("Сумма в EUR", "amount", "text", true, { inputMode: "decimal" }),
        input("Номер подтверждения", "reference")),
      kind === "request" && h("div", { key: kind, className: "ledger-field-grid" },
        input("Получен", "receivedOn", "date"), input("Срок ответа", "dueOn", "date", false), input("Номер запроса", "reference")),
      error && h("p", { role: "alert" }, error),
      h("div", null, h(Button, { rank: "secondary", type: "submit", disabled: !documents.length || (needsDeclaration && !declarationId) }, "Сохранить в архив AEAT"))));
}

function input(label: string, name: string, type = "text", required = true, attrs: Record<string, string | number> = {}) {
  return field(label, id => h("input", { id, name, type, required, maxLength: 500, ...attrs }));
}

function select(label: string, name: string, options: ReadonlyArray<readonly [string, string]>,
  control?: { value: string; onChange: (event: { target: HTMLSelectElement }) => void }) {
  return field(label, id => h("select", { id, name, required: true, ...control },
    h("option", { value: "", disabled: true }, "Выберите"),
    options.map(([value, text]) => h("option", { key: value, value }, text))));
}
