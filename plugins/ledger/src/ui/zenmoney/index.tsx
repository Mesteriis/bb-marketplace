import { useState } from "react";
import type { ZenmoneyView } from "../../core/zenmoney/contract.ts";
import { Metrics } from "../kit/metrics.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { AccountsTab } from "./accounts.tsx";
import { ConnectionTab } from "./connection.tsx";
import { DecisionsTab } from "./decisions.tsx";
import type { OutsideActions } from "./outside.tsx";
import { connectionState, syncedAt } from "./model.ts";
import { TagsTab } from "./tags.tsx";
import "./zenmoney.css";

export type SyncCounts = {
  created: number; linked: number; updated: number; deleted: number; decisions: number; problems: number; hold: number;
  /** A sync's answer: transfers it confirmed by itself (small slice 16). */
  transfers?: number;
};

export interface ZenmoneyScreenProps {
  view: { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: ZenmoneyView };
  saveApp(key: string, secret: string): Promise<void>;
  /** The return address as registered with ZenMoney; `null` — Ledger's own route. */
  setRedirect(value: string | null): Promise<void>;
  /** Opens ZenMoney's consent page in the owner's browser. */
  connect(): Promise<void>;
  /** A ready personal access token: sent once, never kept by the screen. */
  connectToken(token: string): Promise<void>;
  disconnect(): Promise<void>;
  sync(): Promise<SyncCounts>;
  copy(text: string): Promise<void>;
  /** `move`: the token of `previewMove` — operations already taken over go to the new account too. */
  map(zmAccount: string, account: string | null, move?: string): Promise<SyncCounts>;
  previewMove(zmAccount: string, account: string): Promise<{ movable: number; kept: number; waiting: number; token: string }>;
  resolve(key: string, action: "link" | "separate" | "dismiss", candidate?: string): Promise<void>;
  mapTag(tag: string, category: string | null): Promise<void>;
  /** Small slice 20: an own ZenMoney account not bound in Ledger. */
  answerOutside: OutsideActions["answerOutside"];
  previewOutside: OutsideActions["previewOutside"];
  applyOutside: OutsideActions["applyOutside"];
}

/** What each tab receives: the actions and the view already loaded. */
export type ZenmoneyTabProps = Omit<ZenmoneyScreenProps, "view"> & { view: ZenmoneyView };

type Tab = "connection" | "accounts" | "decisions" | "tags";

/** «ZenMoney»: the read-only connection, account mapping, what needs the owner's decision and tag hints. */
export function ZenmoneyScreen(props: ZenmoneyScreenProps) {
  const [tab, setTab] = useState<Tab>();
  if (props.view.status === "loading") return <p role="status">Загрузка ZenMoney…</p>;
  if (props.view.status === "error") return <Notice tone="error">{props.view.message}</Notice>;
  const view = props.view.value;
  const state = connectionState(view.status);
  const current: Tab = tab ?? (view.status.connected && !view.status.needsReconnect ? "accounts" : "connection");
  const mapped = view.accounts.filter(row => row.mapped).length;
  return <section className="ledger-zenmoney" aria-label="ZenMoney">
    <p className="ledger-zenmoney-note">Основной источник новых операций банков. Ledger только читает ZenMoney: ничего не
      записывает и не меняет там; выписки остаются для истории и проверки.</p>
    <Metrics label="Состояние ZenMoney" items={[
      { id: "state", label: "Подключение", value: state.text, ...(state.tone ? { tone: state.tone } : {}), ...(state.note ? { note: state.note } : {}) },
      { id: "synced", label: "Последняя синхронизация", value: view.status.running ? "Идёт…" : syncedAt(view.status.lastSyncAt),
        // Small slice 16: what the last sync confirmed by itself (both sides of one ZenMoney transfer).
        ...(view.status.lastTransfers ? { note: `подтверждено переводов: ${view.status.lastTransfers}` } : {}) },
      { id: "accounts", label: "Сопоставлено счетов", value: `${mapped} из ${view.accounts.length}` },
      { id: "decisions", label: "Требует решения", value: String(view.decisions.length), ...(view.decisions.length ? { tone: "warning" as const } : {}),
        ...(view.status.hold ? { note: `Ожидают подтверждения в ZenMoney: ${view.status.hold}` } : {}) },
    ]} />
    {view.status.needsReconnect && (view.status.method === "token"
      ? <Notice tone="error" label="Нужен новый токен ZenMoney">ZenMoney не принял токен доступа. Синхронизация остановлена, полученные
        операции и сопоставления сохранены. Вставьте новый токен на вкладке «Подключение».</Notice>
      : <Notice tone="error" label="Нужно переподключить ZenMoney">ZenMoney не продлил доступ. Синхронизация
      остановлена, полученные операции и сопоставления сохранены. Нажмите «Подключить ZenMoney» на вкладке «Подключение».</Notice>)}
    {view.status.transfersFailed && <Notice tone="warning" label="Переводы не подтверждены">{view.status.transfersFailed}</Notice>}
    {!view.status.needsReconnect && view.status.lastError && <Notice tone="warning" label="Последняя синхронизация не удалась">
      {view.status.lastError} Повтор — по расписанию раз в час или кнопкой «Синхронизировать сейчас».</Notice>}
    {view.status.problems.length > 0 && <Notice tone="warning" label={`Пропущено записей ZenMoney: ${view.status.problems.length}`}>
      <p className="ledger-zenmoney-strong">Пропущено записей ZenMoney: {view.status.problems.length}</p>
      <p className="ledger-zenmoney-muted">Эти записи не прошли проверку; остальное перенесено. Исправьте их в ZenMoney — они
        придут со следующей синхронизацией.</p>
      <ul className="ledger-zenmoney-problems">{view.status.problems.map(text => <li key={text}>{text}</li>)}</ul>
    </Notice>}
    <Tabs label="Разделы ZenMoney" active={current} onChange={id => setTab(id as Tab)} tabs={[
      { id: "connection", label: "Подключение" }, { id: "accounts", label: "Счета" },
      { id: "decisions", label: "Требует решения", ...(view.decisions.length ? { count: view.decisions.length } : {}) },
      { id: "tags", label: "Теги" },
    ]}>
      {current === "connection" && <ConnectionTab {...props} view={view} />}
      {current === "accounts" && <AccountsTab {...props} view={view} />}
      {current === "decisions" && <DecisionsTab {...props} view={view} />}
      {current === "tags" && <TagsTab {...props} view={view} />}
    </Tabs>
  </section>;
}

export function syncSummary(counts: SyncCounts) {
  const parts = [`новых операций ${counts.created}`, `связано с выпиской ${counts.linked}`, `обновлено ${counts.updated}`,
    `удалено ${counts.deleted}`];
  if (counts.decisions) parts.push(`требует решения ${counts.decisions}`);
  if (counts.problems) parts.push(`не перенесено ${counts.problems}`);
  if (counts.hold) parts.push(`ожидают подтверждения ${counts.hold}`);
  if (counts.transfers) parts.push(`подтверждено переводов ${counts.transfers}`);
  return `Готово: ${parts.join(", ")}.`;
}
