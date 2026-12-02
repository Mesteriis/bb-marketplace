import { useId } from "react";
import { businessContours, businessUsesTimeZone } from "../../core/registry/business-contours.ts";
import type { RegistryRecord } from "../../core/registry/model.ts";
import { BusinessForm } from "../work/registry-forms/index.tsx";
import type { RegistryOperations } from "../work/types.ts";
import "../work/work.css";
import "../theme/theme.css";

const serverVariables = [
  ["LEDGER_TRUST_LOCAL_BB", "Доступ владельца в локальном BB без ключа."],
  ["LEDGER_OWNER_VERIFIER_SHA256", "Проверочное значение для входа владельца."],
  ["LEDGER_BACKUP_GIT_DIR", "Путь к локальному репозиторию резервных копий."],
  ["LEDGER_BACKUP_PRIVATE_GIT_DIR", "Путь к приватному репозиторию копий."],
  ["LEDGER_RESTORE_PROFILE", "Профиль восстановления резервных копий."],
  ["LEDGER_BACKUP_KEY", "Ключ шифрования резервных копий."],
  ["LEDGER_GITHUB_BACKUP", "Включение резервных копий на GitHub."],
  ["LEDGER_BACKUP_GH", "Путь к исполняемому файлу GitHub CLI."],
  ["LEDGER_AUTONAME_CONFIG", "Файл конфигурации с календарём курсов, налоговыми снимками и договором квартального пакета. Блок jira в нём — запасной путь: основной способ подключить Jira — карточка клиента на экране «Клиенты»."],
] as const;

export function LedgerSettings({ children }: { children: React.ReactNode }) {
  return <div className="ledger-theme ledger-native-settings ledger-work">
    {children}
    <details className="lw-card">
      <summary>Серверные переменные</summary>
      <dl className="ledger-detail-fields">
        {serverVariables.map(([name, description]) => <div key={name}>
          <dt><code>{name}</code></dt><dd>{description}</dd>
        </div>)}
      </dl>
    </details>
  </div>;
}

export type JiraSummaryGroup = {
  clientId: string;
  clientName: string;
  connections: { id: string; instance: string; host: string; status: string }[];
};
export type JiraFileFallback = { instance: string; host: string; overridden: boolean };

/** Read-only overview; connections are edited only in the client card. */
export function JiraSummary({ groups, fallbacks, openClient }: {
  groups: readonly JiraSummaryGroup[];
  fallbacks: readonly JiraFileFallback[];
  openClient?(clientId: string, clientName: string): void;
}) {
  const headingId = useId();
  return <section className="lw-card" aria-labelledby={headingId}>
    <h2 id={headingId}>Подключения Jira</h2>
    <p>Адрес, почта и ключ API вводятся в карточке клиента на экране «Клиенты». Ключ хранится в Credential Vault.</p>
    {!groups.length && <p>Подключений Jira пока нет.</p>}
    {groups.map(group => <div key={group.clientId} className="lw-stack">
      <h3>{group.clientName}</h3>
      <ul>
        {group.connections.map(item => <li key={item.id}>{item.instance} · {item.host} · {item.status}</li>)}
      </ul>
      {openClient && <div className="lw-actions">
        <button type="button" onClick={() => openClient(group.clientId, group.clientName)}>
          Открыть карточку клиента «{group.clientName}»
        </button>
      </div>}
    </div>)}
    {fallbacks.length > 0 && <div className="lw-stack">
      <h3>Запасной путь: файл LEDGER_AUTONAME_CONFIG</h3>
      <ul>
        {fallbacks.map(item => <li key={item.instance}>{item.instance} · {item.host} · {item.overridden
          ? "не используется: есть подключение в карточке клиента" : "используется"}</li>)}
      </ul>
    </div>}
  </section>;
}

export function BusinessSettings({ records, operations, onDone }: {
  records: readonly RegistryRecord[];
  operations: Pick<RegistryOperations, "add" | "update">;
  onDone(): void;
}) {
  const headingPrefix = useId();
  const contours = businessContours(records);
  const businesses = records.filter(record => record.kind === "business");
  if (!businesses.length) return <p>В реестре пока нет предпринимателей.</p>;
  return businesses.map(business => {
    const assigned = contours.get(business.id);
    const autonomo = assigned?.has("autonomo") ?? false;
    const labels = [autonomo ? "autónomo" : "", assigned?.has("employment") ? "Трудовой контур" : ""].filter(Boolean);
    const headingId = `${headingPrefix}-${business.id}`;
    return <section className="lw-card" key={business.id} aria-labelledby={headingId}>
      <h2 id={headingId}>{business.name} · {labels.join(", ") || "Контур договоров не задан"}</h2>
      <BusinessForm value={business} showTimeZone={businessUsesTimeZone(records, business.id)} operations={operations} onDone={onDone} />
    </section>;
  });
}
