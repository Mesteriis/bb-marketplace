import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  definePluginApp, experimental_Icon as Icon, experimental_usePluginId, UrlLink, useBbNavigate, type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useLedgerClient } from "./client.tsx";
import { LedgerAppShell, type LedgerClient, type LedgerContext } from "./src/adapters/bb/app-shell/index.ts";
import { ConnectedSettings } from "./src/adapters/bb/app-shell/settings.tsx";
import { ledgerScreens } from "./src/adapters/bb/app-shell/screens.tsx";
import type { LedgerSession } from "./src/adapters/bb/client/index.ts";
import { sectionGroups, sectionTitles, type LedgerSection } from "./src/ui/shell/sections.ts";
import { ledgerActionIcons, ledgerSectionIcons } from "./src/ui/theme/icons.ts";
import { Button } from "./src/ui/kit/button.tsx";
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
  const setContext = useCallback((next: LedgerContext | ((current: LedgerContext) => LedgerContext)) => {
    if (!session || !state || state.client !== client || state.session !== session) return;
    const context = typeof next === "function" ? next(state.context) : next;
    if (context !== state.context) publish({ ...state, context });
  }, [client, session]);

  if (!active || !screens) return <p role="status" className="ledger-theme text-foreground">Загрузка Ledger…</p>;
  return <LedgerAppShell client={active.client} screens={screens} settingsLink={<BusinessSettingsLink />}
    navigation={{ section: sectionAt(subPath), context: active.context, setContext, navigate }} />;
}

/** «Изменить предпринимателя» on the client card leads to the businesses in the plugin's settings. */
function BusinessSettingsLink() {
  const pluginId = experimental_usePluginId();
  return <UrlLink href={`/settings/plugins/${encodeURIComponent(pluginId)}`} className="ledger-text-link">Изменить предпринимателя</UrlLink>;
}

function LedgerSidebar({ subPath }: PluginNavPanelProps) {
  const active = useSessionState();
  const navigate = useLedgerNavigate();
  if (!active?.session) return null;
  const section = sectionAt(subPath);
  return <nav aria-label="Разделы Ledger" className="ledger-theme ledger-native-nav">
    {routes.map(({ title, items }) => <div key={title} role="group" aria-label={title}>
      <p className="ledger-nav-label">{title}</p>
      {items.map(item => <button key={item.id} type="button"
        aria-current={section === item.id ? "page" : undefined}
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
  const { client, contract, account, project, period } = active.context;
  // Only what is chosen; the context bar above every section is where the choice is made.
  const rows = ([["Клиент", client], ["Договор", contract], ["Счёт", account], ["Проект", project], ["Месяц", period]] as const)
    .filter(([, value]) => value);
  return <section aria-label="Рабочий контекст Ledger" className="ledger-theme ledger-native-details">
    <h2>Рабочий контекст</h2>
    {rows.length
      ? <dl className="ledger-detail-fields">
        {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value!.label}</dd></div>)}
      </dl>
      : <p className="ledger-empty-state">Клиент выбирается в строке над разделом.</p>}
    <p className="ledger-detail-section">{sectionTitles[sectionAt(subPath)]}</p>
  </section>;
}

function LedgerSettingsLink() {
  const pluginId = experimental_usePluginId();
  return <UrlLink href={`/settings/plugins/${encodeURIComponent(pluginId)}`}
    className="ledger-theme ledger-settings-link inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
    <Icon name={ledgerActionIcons.settings} className="ledger-icon" aria-hidden />
    Настройки
  </UrlLink>;
}

function LedgerSettings() {
  const navigate = useLedgerNavigate();
  const openClient = useCallback((id: string, label: string) => {
    if (state?.session) publish({ ...state, context: { client: { id, label } } });
    navigate("clients");
  }, [navigate]);
  return <ConnectedSettings client={useSessionState()?.client} openClient={openClient}
    back={<Button rank="quiet" onClick={() => navigate("overview")}>← В «Макош Расчёты»</Button>} />;
}

export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: "ledger-session", component: LedgerSessionOwner });
  app.slots.navPanel({
    id: panelId, path: panelId, title: "Макош Расчёты", icon: "ListTodo", component: LedgerPage,
    experimental_sidebar: LedgerSidebar, headerContent: LedgerSettingsLink,
  });
  app.slots.experimental_tab({
    // An on-demand tab: the SDK has no width or default-open option for a fixed tab, and the context bar already
    // shows the choice, so Ledger does not pin a mostly empty side panel next to the work area.
    id: "ledger-details", title: "Детали", icon: "List", availability: "action", layout: "padded",
    context: { kind: "nav-panel", panelId }, component: LedgerDetails,
  });
  app.slots.settingsSection({ id: "ledger-configuration", title: "Конфигурация Ledger", component: LedgerSettings });
});
