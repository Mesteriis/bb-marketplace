import { createElement as h, useRef, useState, type FormEvent } from "react";
import { Card, LoadState, Screen } from "./primitives.ts";
import { ImportSummaryView } from "./summary.ts";
import type { ImportMapping, ImportResult, ImportSource, ImportSummary, MacTowerImportProps } from "./types.ts";
import { Button } from "../kit/button.tsx";
import { Field } from "../kit/field.tsx";

const operatorId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const problems: Record<Extract<ImportResult, { ok: false }>["code"], string> = {
  stale: "Предпросмотр устарел. Создайте новый предпросмотр.",
  conflict: "В партии есть конфликт. Импорт приостановлен.",
  forbidden: "Недостаточно прав.",
  invalid_mapping: "Проверьте сопоставление Jira и идентификатор архива.",
  unavailable: "Не удалось выполнить операцию импорта.",
};

function MappingFields({ connections, mapping, change }: {
  connections: readonly string[];
  mapping: ImportMapping;
  change: (mapping: ImportMapping) => void;
}) {
  return h("div", { className: "ledger-field-grid" },
    h(Field, { label: "Идентификатор архива", children: (control: { id: string }) => h("input", { ...control,
      value: mapping.archive, maxLength: 128, required: true,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => change({ ...mapping, archive: event.currentTarget.value }),
    }) }),
    connections.map(connection => h(Field, { key: connection, label: `Экземпляр Jira для ${connection}`, children: (control: { id: string }) => h("input", { ...control,
      value: Object.hasOwn(mapping.connections, connection) ? mapping.connections[connection] : "",
      maxLength: 128, required: true,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => change({
        ...mapping, connections: { ...mapping.connections, [connection]: event.currentTarget.value },
      }),
    }) })),
  );
}

function ImportBatch({ data, preview, apply }: Pick<MacTowerImportProps, "preview" | "apply"> & { data: ImportSource }) {
  const { source, revision } = data;
  const [mapping, setMapping] = useState(data.mapping);
  const [review, setReview] = useState<{ revision: string; summary: ImportSummary }>();
  const [receipt, setReceipt] = useState<ImportSummary>();
  const [pending, setPending] = useState<"preview" | "apply">();
  const [problem, setProblem] = useState<string>();
  const lock = useRef(false);

  const requestMapping: ImportMapping = {
    archive: mapping.archive.trim(),
    connections: Object.fromEntries(source.connections.map(connection => [
      connection, Object.hasOwn(mapping.connections, connection) ? mapping.connections[connection].trim() : "",
    ])),
  };
  const valid = operatorId.test(requestMapping.archive) && Object.values(requestMapping.connections).every(id => operatorId.test(id));
  const stale = review !== undefined && review.revision !== revision;
  const canApply = valid && review && !stale && review.summary.counts.conflict === 0 && tokenPattern.test(review.summary.token);
  const summary = receipt ?? review?.summary;
  const message = problem ?? (stale ? problems.stale : review?.summary.counts.conflict ? problems.conflict : undefined);

  function change(next: ImportMapping) {
    setMapping(next);
    setReview(undefined);
    setReceipt(undefined);
    setProblem(undefined);
  }

  async function run(operation: "preview" | "apply", action: () => Promise<ImportResult>) {
    if (lock.current) return;
    lock.current = true;
    setPending(operation);
    setReview(undefined);
    setReceipt(undefined);
    setProblem(undefined);
    try {
      const result = await action();
      if (!result.ok) {
        setProblem(problems[result.code]);
        return;
      }
      if (!tokenPattern.test(result.data.token)
        || (operation === "apply" && (result.data.token !== review?.summary.token || result.data.counts.conflict !== 0))) {
        setProblem(problems.unavailable);
        return;
      }
      if (operation === "preview") setReview({ revision, summary: result.data });
      else setReceipt(result.data);
    } catch {
      setProblem(problems.unavailable);
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid) void run("preview", () => preview({ sourceId: source.id, revision, mapping: requestMapping }));
  }

  function confirm() {
    if (canApply) void run("apply", () => apply({ sourceId: source.id, revision, token: review.summary.token }));
  }

  return h(Card, {
    title: "Пакет MacTower",
    children: [
      h("p", { key: "source" }, source.label),
      h("form", { key: "mapping", onSubmit: submit },
        h("fieldset", { disabled: pending !== undefined },
          h("legend", null, "Сопоставление Jira"),
          h(MappingFields, { connections: source.connections, mapping, change }),
          !valid && h("p", { className: "lo-help" }, "Укажите идентификаторы из латинских букв, цифр, точек, дефисов или подчёркиваний. Первый символ — буква или цифра."),
          h("div", { className: "lo-actions" },
            h(Button, { rank: "secondary", type: "submit", disabled: !valid }, "Просмотреть перенос"),
            h(Button, { rank: "primary", disabled: !canApply, onClick: confirm }, "Подтвердить перенос")))),
      h("div", { key: "status", role: "status" }, pending === "preview" ? "Готовится предпросмотр…"
        : pending === "apply" ? "Импорт выполняется…" : receipt ? "Перенос подтверждён." : null),
      message && h("p", { key: "problem", role: "alert", className: "lo-notice" }, message),
      summary && h(ImportSummaryView, { key: "summary", summary }),
    ],
  });
}

export function MacTowerImportScreen({ state, preview, apply }: MacTowerImportProps) {
  return h(Screen, {
    title: "Перенос MacTower",
    children: state.status === "ready"
      ? h(ImportBatch, {
        key: JSON.stringify([state.data.source.id, state.data.source.connections, state.data.mapping]),
        data: state.data, preview, apply,
      })
      : h(LoadState, { status: state.status, empty: "Нет подготовленных снимков MacTower." }),
  });
}
