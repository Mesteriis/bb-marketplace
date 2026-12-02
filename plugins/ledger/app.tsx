import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  definePluginApp, experimental_Icon as Icon, experimental_usePluginId, UrlLink, useBbNavigate, type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useLedgerClient } from "./client.tsx";
import { LedgerAppShell, type LedgerClient, type LedgerContext } from "./src/adapters/bb/app-shell/index.ts";
import { ledgerScreens } from "./src/adapters/bb/app-shell/screens.tsx";
import type { LedgerSession } from "./src/adapters/bb/client/index.ts";
import { sectionGroups, sectionTitles, type LedgerSection } from "./src/ui/shell/sections.ts";
import { ledgerActionIcons, ledgerSectionIcons } from "./src/ui/theme/icons.ts";
import "./src/ui/theme/theme.css";

const panelId = "ledger";
const routes = sectionGroups.map(({ title, items }) => ({
  title, items: items.filter(item => item.id !== "migration"),
})).filter(group => group.items.length > 0);
const routeIds = new Set<string>(routes.flatMap(group => group.items.map(item => item.id)));

function sectionAt(subPath: string): LedgerSection {
  return routeIds.has(subPath) ? subPath as LedgerSection : "overview";
}

interface SessionState {
  client: LedgerClient;
  session: LedgerSession | null;
  context: LedgerContext;
}

// BB mounts the page, sidebar and details in separate trees. The app overlay
// owns the client for the lifetime of the plugin window, including Settings.
let state: SessionState | undefined;
const listeners = new Set<() => void>();

function publish(next: SessionState | undefined) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function useSessionState() {
  return useSyncExternalStore(subscribe, () => state);
}

function LedgerSessionOwner() {
  const client = useLedgerClient();
  useLayoutEffect(() => {
    publish({ client, session: client.getSession(), context: {} });
    const unsubscribe = client.subscribe(() => {
      if (state?.client !== client) return;
      const session = client.getSession();
      if (session !== state.session) publish({ client, session, context: {} });
    });
    return () => {
      unsubscribe();
      if (state?.client === client) publish(undefined);
      client.reset();
    };
  }, [client]);
  return null;
}

function useLedgerNavigate() {
  const navigate = useBbNavigate();
  return useCallback((section: LedgerSection) => {
    if (routeIds.has(section)) navigate.toPluginPanel(panelId, { subPath: section });
  }, [navigate]);
}

export function LedgerPage({ subPath }: PluginNavPanelProps) {
  const active = useSessionState();
  const client = active?.client;
  const screens = useMemo(() => client && ledgerScreens(client), [client]);
  const navigate = useLedgerNavigate();
  const session = active?.session;
  const setContext = useCallback((context: LedgerContext) => {
    if (session && state && state.client === client && state.session === session) publish({ ...state, context });
  }, [client, session]);

  if (!active || !screens) return <p role="status" className="ledger-theme text-foreground">Загрузка Ledger…</p>;
  return <LedgerAppShell client={active.client} screens={screens}
    navigation={{ section: sectionAt(subPath), context: active.context, setContext, navigate }} />;
}

function LedgerSidebar({ subPath }: PluginNavPanelProps) {
  const active = useSessionState();
  const navigate = useLedgerNavigate();
  if (!active?.session) return null;
  const section = sectionAt(subPath);
  return <nav aria-label="Разделы Ledger" className="ledger-theme h-full space-y-3 overflow-y-auto p-2 text-foreground">
    {routes.map(({ title, items }) => <div key={title} role="group" aria-label={title}>
      <p className="px-2 py-1 text-xs text-muted-foreground">{title}</p>
      {items.map(item => <button key={item.id} type="button"
        aria-current={section === item.id ? "page" : undefined}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent"
        onClick={() => navigate(item.id)}>
        <Icon name={ledgerSectionIcons[item.id]} className="ledger-icon" aria-hidden />
        {item.title}
      </button>)}
    </div>)}
  </nav>;
}

function LedgerDetails({ subPath }: PluginNavPanelProps) {
  const active = useSessionState();
  if (!active?.session) return <p className="ledger-theme text-foreground">Войдите в Ledger, чтобы увидеть рабочий контекст.</p>;
  const { client, contract, project, period } = active.context;
  return <section aria-label="Рабочий контекст Ledger" className="ledger-theme text-foreground">
    <dl className="grid gap-3 break-words text-sm">
      <div><dt className="text-muted-foreground">Раздел</dt><dd>{sectionTitles[sectionAt(subPath)]}</dd></div>
      <div><dt className="text-muted-foreground">Клиент</dt><dd>{client?.label ?? "Не выбран"}</dd></div>
      {contract && <div><dt className="text-muted-foreground">Договор</dt><dd>{contract.label}</dd></div>}
      <div><dt className="text-muted-foreground">Проект</dt><dd>{project?.label ?? "Не выбран"}</dd></div>
      <div><dt className="text-muted-foreground">Период</dt><dd>{period?.label ?? "Не выбран"}</dd></div>
    </dl>
  </section>;
}

function LedgerSettingsLink() {
  const pluginId = experimental_usePluginId();
  return <UrlLink href={`/settings/plugins/${encodeURIComponent(pluginId)}`}
    className="ledger-theme inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
    <Icon name={ledgerActionIcons.settings} className="ledger-icon" aria-hidden />
    Настройки
  </UrlLink>;
}

function LedgerSettings() {
  return <div className="ledger-theme space-y-3 text-sm text-foreground">
    <p>Параметры Ledger задаются в окружении сервера BB.</p>
    <dl className="grid gap-3 break-words">
      <div><dt><code>LEDGER_TRUST_LOCAL_BB=1</code></dt><dd>Открывать Ledger без ключа в локальном BB.</dd></div>
      <div><dt><code>LEDGER_OWNER_VERIFIER_SHA256</code></dt><dd>Проверочное значение для входа владельца.</dd></div>
      <div><dt><code>LEDGER_AUTONAME_CONFIG</code></dt><dd>Путь к закрытому файлу с условиями договоров, календарём, подключениями Jira и налоговыми вводными.</dd></div>
      <div><dt><code>LEDGER_BACKUP_GIT_DIR</code></dt><dd>Путь к локальному репозиторию резервных копий.</dd></div>
      <div><dt><code>LEDGER_BACKUP_KEY</code></dt><dd>Ключ шифрования резервных копий.</dd></div>
    </dl>
  </div>;
}

export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: "ledger-session", component: LedgerSessionOwner });
  app.slots.navPanel({
    id: panelId, path: panelId, title: "Макош Расчёты", icon: "ListTodo", component: LedgerPage,
    experimental_sidebar: LedgerSidebar, headerContent: LedgerSettingsLink,
  });
  app.slots.experimental_tab({
    id: "ledger-details", title: "Детали", icon: "List", availability: "fixed", layout: "padded",
    context: { kind: "nav-panel", panelId }, component: LedgerDetails,
  });
  app.slots.settingsSection({ id: "ledger-configuration", title: "Конфигурация Ledger", component: LedgerSettings });
});
