import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ComponentType, ReactNode } from "react";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import { LedgerClientError } from "../client/index.ts";
import type { createLedgerClient, LedgerSession } from "../client/index.ts";
import { AccessForm } from "./access-form.ts";
import { Workspace } from "./workspace.ts";
import type { WorkspaceNavigation, WorkspaceWorkOptions } from "./workspace.ts";
import "./app-shell.css";

export type LedgerClient = ReturnType<typeof createLedgerClient>;
export type WorkSection = "clients" | "contracts" | "time";
export type ConnectedSection = Exclude<LedgerSection, WorkSection>;

interface ContextChoice {
  readonly id: string;
  readonly label: string;
}

export interface LedgerContext {
  readonly client?: ContextChoice;
  readonly project?: ContextChoice;
  readonly contract?: ContextChoice;
  readonly period?: ContextChoice;
  /** The settlement account of the chosen contract, shown in the context bar and the details panel. */
  readonly account?: ContextChoice;
  /** The taxpayer of the reporting sections (tax planning, quarterly package, AEAT archive); clients do not change it. */
  readonly business?: ContextChoice;
  /** The once-per-session automatic client choice has run; the owner's later choice, «Все клиенты» included, stays. */
  readonly autoChecked?: boolean;
  /** «Время и встречи» opens on this tab, e.g. from «Разобрать встречи», until the owner picks a tab or leaves the section. */
  readonly timeTab?: "meetings";
  /** «Расходы и компенсации» opens with the «К компенсации» filter, e.g. from the overview, until the owner changes it. */
  readonly expenseFilter?: "compensation";
  /** «Договоры» open the chosen contract's card on «Юридическая оценка», e.g. from the overview's line. */
  readonly reviewTab?: true;
  /** «Личные финансы» open on these operations, e.g. a category of «Бюджет», until the owner leaves the section. */
  readonly personalFilter?: { readonly region: "ES" | "RU"; readonly month: string; readonly category: string };
}

export interface LedgerScreenProps {
  readonly session: LedgerSession;
  readonly context: LedgerContext;
  /** A value, or an update from the current context for changes computed after an await or in an effect. */
  readonly setContext: (context: LedgerContext | ((current: LedgerContext) => LedgerContext)) => void;
  readonly navigate: (section: LedgerSection) => void;
  readonly call: LedgerClient["call"];
}

export interface LedgerAppShellProps {
  client: LedgerClient;
  screens: Partial<Record<ConnectedSection, ComponentType<LedgerScreenProps>>>;
  /** Supply the session that was current when the catalogs were loaded. */
  work?: WorkspaceWorkOptions & { readonly session: LedgerSession };
  navigation?: WorkspaceNavigation;
  /** The host's link to the businesses in the plugin settings, shown on the client card. */
  settingsLink?: ReactNode;
  /** The mark of «Новый счёт» in the top bar: the host's icon, which `src/ui` cannot import. */
  newInvoiceIcon?: ReactNode;
}

export type { WorkspaceWorkOptions } from "./workspace.ts";

function messageFrom(error: unknown) {
  return error instanceof LedgerClientError ? error.message : "Операция Ledger не выполнена.";
}

export function LedgerAppShell({ client, screens, work, navigation, settingsLink, newInvoiceIcon }: LedgerAppShellProps) {
  const session = useSyncExternalStore(client.subscribe, client.getSession);
  const reconnecting = useSyncExternalStore(client.subscribe, client.isReconnecting);
  const [last, setLast] = useState({ session, client, key: 0 });
  const [notice, setNotice] = useState("");
  const [retryUntil, setRetryUntil] = useState(0);
  const [clock, setClock] = useState(0);
  const [pending, setPending] = useState(false);
  const activeOperation = useRef<symbol | undefined>(undefined);

  if (last.session !== session || last.client !== client) {
    // A replacement session can be delivered in the same commit as the old session's reset.
    setLast({ session, client, key: last.key + 1 });
    if (last.client !== client) {
      setNotice("");
      setRetryUntil(0);
      setPending(false);
    } else if (last.session && !session) {
      setNotice(new LedgerClientError("session_ended").message);
    }
  }

  const ownsClient = navigation === undefined;
  const [entry, setEntry] = useState<{ client: LedgerClient; trusted: boolean }>();
  useLayoutEffect(() => () => {
    activeOperation.current = undefined;
    if (ownsClient) client.reset();
  }, [client, ownsClient]);

  const retrySeconds = Math.max(0, Math.ceil((retryUntil - clock) / 1000));
  useEffect(() => {
    if (retrySeconds === 0) return;
    const timeout = setTimeout(() => setClock(Date.now()), Math.min(1000, retryUntil - clock));
    return () => clearTimeout(timeout);
  }, [retrySeconds, retryUntil, clock]);

  async function run(operation: () => Promise<unknown>) {
    if (activeOperation.current) return;
    const request = Symbol();
    activeOperation.current = request;
    setNotice("");
    setPending(true);
    try {
      await operation();
      if (activeOperation.current === request) setNotice("");
    } catch (error) {
      if (activeOperation.current !== request) return;
      setNotice(messageFrom(error));
      if (error instanceof LedgerClientError && error.retryAfterSeconds !== undefined) {
        const now = Date.now();
        setClock(now);
        setRetryUntil(now + error.retryAfterSeconds * 1000);
      }
    } finally {
      if (activeOperation.current === request) {
        activeOperation.current = undefined;
        setPending(false);
      }
    }
  }

  useEffect(() => {
    if (ownsClient) return;
    const known = client.getTrustedEntry();
    if (known !== undefined) {
      setEntry({ client, trusted: known });
      return;
    }
    let active = true;
    void client.enter().then(
      result => { if (active) setEntry({ client, trusted: result !== null }); },
      error => {
        if (!active) return;
        setEntry({ client, trusted: true });
        setNotice(messageFrom(error));
      },
    );
    return () => { active = false; };
  }, [client, ownsClient]);

  if (!session && !ownsClient && entry?.client !== client) {
    return h("p", { role: "status", className: "ledger-theme text-foreground" }, "Открытие Ledger…");
  }
  const trusted = !ownsClient && entry?.client === client && entry.trusted;

  if (!session) return h(AccessForm, {
    native: !ownsClient, trusted, pending, retrySeconds, message: notice,
    onUnlock: credential => {
      if (Date.now() >= retryUntil) void run(async () => {
        if (!trusted) return client.unlock(credential);
        const result = await client.enter();
        if (result === null) setEntry({ client, trusted: false });
      });
    },
  });

  const workspace = h(Workspace, { key: last.key, client, session, screens, work, navigation, settingsLink, newInvoiceIcon,
    onLogout: client.getTrustedEntry() === true ? undefined : () => void run(client.logout),
  });
  // Trusted BB restarts the plugin: the screen and its unsaved forms stay while the client enters again.
  return reconnecting
    ? h(Fragment, null, h("p", { role: "status", className: "ledger-reconnecting ledger-theme" }, "Ledger переподключается…"), workspace)
    : workspace;
}
