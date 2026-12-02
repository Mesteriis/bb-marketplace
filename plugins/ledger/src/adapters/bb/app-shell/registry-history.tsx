import { useState } from "react";
import { z } from "zod";
import { journalEntry } from "../../../core/registry/model.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const page = z.object({ items: journalEntry.array(), next: z.int().positive().nullable() });
const changes = {
  add: "Добавление записи", update: "Изменение записи",
  closeRate: "Завершение ставки", setSettlement: "Изменение расчётной настройки",
};
const kinds: Record<z.output<typeof journalEntry>["kind"], string> = {
  business: "Организация", client: "Клиент", project: "Проект", contract: "Договор",
  personalIncome: "Личный доход", contractVersion: "Версия договора", rate: "Ставка", signedFile: "Подписанный файл",
  settlement: "Расчётная настройка", employmentDocument: "Документ по трудовому договору", jiraConnection: "Подключение Jira",
};

export function RegistryHistory({ call }: Pick<LedgerScreenProps, "call">) {
  const [after, setAfter] = useState<number>();
  return <section aria-label="Журнал реестра">
    <h2>Журнал реестра</h2>
    <RegistryHistoryPage key={after} call={call} after={after} next={setAfter} />
  </section>;
}

function RegistryHistoryPage({ call, after, next }: Pick<LedgerScreenProps, "call"> & {
  after?: number; next(cursor?: number): void;
}) {
  const { data } = useFinanceData(async () => page.parse(await call("registry.journal", { after, limit: 50 })));
  if (data.status === "loading") return <p role="status">Загрузка журнала реестра…</p>;
  if (data.status === "error") return <p role="alert">{data.message}</p>;
  const { items, next: cursor } = data.value;
  return <>
    {items.length ? <ul>{items.map(entry => <li key={entry.sequence}>
      <time dateTime={entry.at}>{new Date(entry.at).toLocaleString("ru")}</time>
      {" · "}{changes[entry.action]}{" · "}{kinds[entry.kind]}{" · "}{entry.recordId}
    </li>)}</ul> : <p>Изменений реестра пока нет.</p>}
    {after !== undefined && <button type="button" onClick={() => next()}>К началу журнала</button>}
    {cursor !== null && <button type="button" onClick={() => next(cursor)}>Следующая страница журнала</button>}
  </>;
}
