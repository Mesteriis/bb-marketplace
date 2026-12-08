import { useId, type ReactNode } from "react";
import { businessContours, businessUsesTimeZone } from "../../core/registry/business-contours.ts";
import type { RegistryRecord } from "../../core/registry/model.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Notice } from "../kit/notice.tsx";
import { OrganizationCardView } from "../registry-card/index.tsx";
import { BusinessForm } from "../work/registry-forms/index.tsx";
import type { RegistryOperations } from "../work/types.ts";
import "../work/work.css";
import "../theme/theme.css";
import "./settings.css";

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

const scopeNames: Record<string, string> = {
  registry: "Реестр", time: "Время и встречи", archive: "Архив и отчётность", expenses: "Расходы",
  "git-backup": "Резервные копии", telegram: "Поиск в Telegram",
};

/** What the owner's session opens; `until` is the local time it ends at. */
export interface SettingsAccess { open: boolean; until?: string; scopes: readonly string[] }

function Section({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return <section className="ledger-settings-section" aria-labelledby={heading}>
    <h2 id={heading}>{title}</h2>
    {children}
  </section>;
}

/**
 * «Конфигурация Ledger» in BB's settings: a way back to the app, access, the businesses, Jira connections and the
 * server variables (folded).
 */
export function LedgerSettings({ back, access, children }: { back?: ReactNode; access: SettingsAccess; children: ReactNode }) {
  return <div className="ledger-theme ledger-native-settings ledger-work ledger-settings">
    {back && <div className="ledger-settings-back">{back}</div>}
    <Section title="Доступ">
      {access.open
        ? <dl className="ledger-settings-facts">
          <div><dt>Сеанс владельца</dt><dd>Открыт{access.until ? ` до ${access.until}` : ""}</dd></div>
          <div><dt>Разделы</dt><dd>{access.scopes.map(scope => scopeNames[scope] ?? scope).join(", ") || "—"}</dd></div>
        </dl>
        : <Notice tone="info">Доступ к данным Ledger закрыт. Войдите в «Макош Расчёты» ключом доступа, чтобы править предпринимателей.</Notice>}
    </Section>
    {children}
    <Disclosure label="Серверные переменные">
      <dl className="ledger-settings-variables">
        {serverVariables.map(([name, description]) => <div key={name}>
          <dt><code>{name}</code></dt><dd>{description}</dd>
        </div>)}
      </dl>
    </Disclosure>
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
  const rows = groups.flatMap(group => group.connections.map((item, index) => ({ id: item.id, cells: {
    client: group.clientName, instance: item.instance, host: item.host, status: item.status,
    action: index === 0 && openClient
      ? <Button rank="quiet" aria-label={`Открыть карточку клиента «${group.clientName}»`}
        onClick={() => openClient(group.clientId, group.clientName)}>Карточка клиента</Button> : "",
  } })));
  return <Section title="Подключения Jira">
    <p>Адрес, почта и ключ API вводятся в карточке клиента на экране «Клиенты». Ключ хранится в Credential Vault.</p>
    {rows.length ? <DataTable label="Подключения Jira" columns={[
      { key: "client", label: "Клиент" }, { key: "instance", label: "Инстанс" }, { key: "host", label: "Адрес" },
      { key: "status", label: "Состояние" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "connections", rows }]} /> : <EmptyState>Подключений Jira пока нет.</EmptyState>}
    {fallbacks.length > 0 && <Disclosure label="Запасной путь: файл LEDGER_AUTONAME_CONFIG">
      <ul>
        {fallbacks.map(item => <li key={item.instance}>{item.instance} · {item.host} · {item.overridden
          ? "не используется: есть подключение в карточке клиента" : "используется"}</li>)}
      </ul>
    </Disclosure>}
  </Section>;
}

/** Every business with its requisites form; the time zone only for the autónomo one. */
export function BusinessSettings({ records, operations, onDone }: {
  records: readonly RegistryRecord[];
  operations: Pick<RegistryOperations, "add" | "update" | "exportCard" | "cardAccounts">;
  onDone(): void;
}) {
  const headingPrefix = useId();
  const contours = businessContours(records);
  const businesses = records.filter(record => record.kind === "business");
  return <Section title="Предприниматели">
    {!businesses.length ? <EmptyState>В реестре пока нет предпринимателей.</EmptyState> : businesses.map(business => {
      const assigned = contours.get(business.id);
      const autonomo = assigned?.has("autonomo") ?? false;
      const labels = [autonomo ? "autónomo" : "", assigned?.has("employment") ? "Трудовой контур" : ""].filter(Boolean);
      const headingId = `${headingPrefix}-${business.id}`;
      return <section className="lw-card ledger-settings-business" key={business.id} aria-labelledby={headingId}>
        <h3 id={headingId}>{business.name} · {labels.join(", ") || "Контур договоров не задан"}</h3>
        <BusinessForm value={business} rank="secondary" showTimeZone={businessUsesTimeZone(records, business.id)} operations={operations} onDone={onDone} />
        <Disclosure label="Карточка организации">
          <OrganizationCardView record={business} title={`Реквизиты для договора и оплаты · ${business.name}`} canEdit={Boolean(operations.update)} onSaved={onDone}
            port={{ save: (next, expected) => operations.update!(next as typeof business, expected as typeof business),
              ...operations.exportCard ? { exportCard: (kind, id, language, format) => operations.exportCard!({ kind, id, language, format }) } : {},
              ...operations.cardAccounts ? { accounts: (businessId: string) => operations.cardAccounts!({ businessId }) } : {} }} />
        </Disclosure>
      </section>;
    })}
  </Section>;
}
