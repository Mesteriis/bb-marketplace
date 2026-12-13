import { createElement as h, Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { formatInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { settlementChoices } from "../../../ui/accounts/model.ts";
import { WorkSelection } from "../../../ui/work/index.tsx";
import { ConfirmDialog } from "../../../ui/kit/dialog.tsx";
import { LedgerContentHeading } from "../../../ui/shell/content-heading.ts";
import { LedgerShell } from "../../../ui/shell/ledger-shell.ts";
import { areaOf } from "../../../ui/shell/areas.ts";
import { PageHead } from "../../../ui/shell/page-head.ts";
import { SubNav } from "../../../ui/shell/sub-nav.ts";
import { TopBar } from "../../../ui/shell/top-bar.ts";
import { BusyLine } from "./busy.ts";
import { sheetAllowed } from "../../../ui/invoice-sheet/model.ts";
import { clientMoneyPort } from "./client-money.ts";
import { ConnectedInvoiceSheet } from "./invoice-sheet.tsx";
import { contextFreeSections, sectionTitles, type LedgerSection } from "../../../ui/shell/sections.ts";
import { LedgerClientError } from "../client/index.ts";
import { ConnectedWork } from "./work.tsx";
import { ConnectedContextBar, defaultMonth, markRegistryChanged } from "./context-bar.tsx";
import { WorkNeighbours } from "./work-near.tsx";
import { WidePage } from "../../../ui/shell/wide-page.ts";
import "../../../ui/shell/wide-page.css";
import { LedgerWorkScreen, type LedgerWorkScreenProps } from "../work-screen/index.tsx";
import type { LedgerAppShellProps, LedgerContext, LedgerScreenProps, WorkSection } from "./index.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { contractReviewPort } from "./contract-review.ts";
import { ConnectedGoto } from "./goto.tsx";
import { UndoBar, UndoContext } from "../../../ui/kit/undo-bar.tsx";
import { createUndo } from "../../../ui/kit/undo.ts";
import { gotoKey } from "../../../ui/goto/model.ts";

export type WorkspaceWorkOptions = Pick<LedgerWorkScreenProps,
  "targets" | "meetings" | "jiraUnavailable" | "runningTimer">;

export interface WorkspaceNavigation {
  section: LedgerSection;
  context: LedgerContext;
  setContext: LedgerScreenProps["setContext"];
  navigate: LedgerScreenProps["navigate"];
}

interface WorkspaceProps extends LedgerAppShellProps {
  session: LedgerScreenProps["session"];
  onLogout?: () => void;
}

function isWorkSection(section: LedgerSection): section is WorkSection {
  return section === "clients" || section === "contracts" || section === "time";
}

export function Workspace({ client, session, screens, work, navigation, onLogout, settingsLink, newInvoiceIcon }: WorkspaceProps) {
  const [localSection, selectSection] = useState<LedgerSection>("overview");
  const [sheet, setSheet] = useState(false);
  /** «Отменить» of the last quick action: one bar for the whole app. */
  const undo = useMemo(() => createUndo(), []);
  /** «Перейти» is open. */
  const [goto, setGoto] = useState(false);
  const [epoch, setEpoch] = useState(0);
  // The wide dashboard, W8: a change of the registry made on «Клиенты» or «Договоры» reads their neighbours again.
  const [registryRevision, setRegistryRevision] = useState(0);
  const [localContext, selectContext] = useState<LedgerContext>({});
  const section = navigation?.section ?? localSection;
  const context = navigation?.context ?? localContext;
  const changeSection = navigation?.navigate ?? selectSection;
  const changeContext = navigation?.setContext ?? selectContext;
  const root = useRef<HTMLDivElement>(null);
  const sessionId = useId();

  useLayoutEffect(() => {
    root.current?.querySelector("main")?.focus();
  }, [section]);
  // Ledger's pinned navigation fits the pane it scrolls in, not the window: BB's own bars take part of the window.
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => node.style.setProperty("--ledger-pane-height", `${node.clientHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const sessionIsCurrent = useCallback(() => client.getSession() === session, [client, session]);
  const call: LedgerScreenProps["call"] = useCallback(async (method, input) => {
    if (!sessionIsCurrent()) throw new LedgerClientError("session_ended");
    return client.call(method, input);
  }, [client, sessionIsCurrent]);
  const navigate = useCallback((next: LedgerSection) => {
    if (sessionIsCurrent()) changeSection(next);
  }, [sessionIsCurrent, changeSection]);
  // A requested time tab lasts while the owner stays on «Время и встречи», whichever way the section changed.
  useEffect(() => {
    if (section !== "time" && context.timeTab) changeContext(current => current.timeTab ? { ...current, timeTab: undefined } : current);
  }, [section, context.timeTab, changeContext]);
  // «К компенсации» from the overview lasts while the owner stays on the expenses.
  useEffect(() => {
    if (section !== "expenses" && context.expenseFilter) {
      changeContext(current => current.expenseFilter ? { ...current, expenseFilter: undefined } : current);
    }
  }, [section, context.expenseFilter, changeContext]);
  // A category from «Бюджет» lasts while the owner stays on «Личные финансы».
  useEffect(() => {
    if (section !== "personal" && context.personalFilter) {
      changeContext(current => current.personalFilter ? { ...current, personalFilter: undefined } : current);
    }
  }, [section, context.personalFilter, changeContext]);
  const setContext = useCallback((next: Parameters<LedgerScreenProps["setContext"]>[0]) => {
    if (sessionIsCurrent()) changeContext(next);
  }, [sessionIsCurrent, changeContext]);
  // A registry form with unsaved changes: the context bar asks before it opens another client.
  const unsaved = useRef(false);
  const setUnsaved = useCallback((value: boolean) => { unsaved.current = value; }, []);
  const [pendingContext, setPendingContext] = useState<LedgerContext>();
  const barContext = useCallback((next: Parameters<LedgerScreenProps["setContext"]>[0]) => {
    const resolved = typeof next === "function" ? next(context) : next;
    if (unsaved.current && resolved.client?.id !== context.client?.id) setPendingContext(resolved);
    else setContext(next);
  }, [context, setContext]);
  /** «Перейти» to a client or a contract: as the context bar, it asks first when a registry form is not saved. */
  const pendingSection = useRef<LedgerSection | undefined>(undefined);
  const openWith = useCallback((next: LedgerContext, target: LedgerSection) => {
    if (unsaved.current && next.client?.id !== context.client?.id) {
      pendingSection.current = target;
      setPendingContext(next);
      return;
    }
    setContext(next);
    navigate(target);
  }, [context, setContext, navigate]);

  const workRpc: LedgerWorkScreenProps["rpc"] = useCallback(async (method, input, signal) => {
    signal.throwIfAborted();
    return call(method, input);
  }, [call]);

  // The contract card picks its settlement account from the owner's accounts when the session may read them.
  const canReadAccounts = session.scopes.includes("archive");
  const accountChoices = useCallback(async () => {
    const { accounts } = accountsRpcSchemas["accounts.list"].output.parse(await call("accounts.list", {}));
    return settlementChoices(accounts);
  }, [call]);

  const employmentCall = useCallback(async (method: string, input: object, signal: AbortSignal) => {
    signal.throwIfAborted();
    const response = await call(method, input);
    signal.throwIfAborted();
    if (!sessionIsCurrent()) throw new LedgerClientError("session_ended");
    return response;
  }, [call, sessionIsCurrent]);

  const clientBalances = useCallback(async (clientId: string, signal: AbortSignal) => {
    const rows = settlementSchemas["settlements.balances"].output.parse(await employmentCall("settlements.balances", { clientId }, signal));
    // Contracts together, per currency: the card shows the client, the contract's own rest is in «Счета».
    const totals = new Map<string, { minor: bigint; advance: bigint }>();
    for (const row of rows.filter(item => item.clientId === clientId)) {
      const total = totals.get(row.currency) ?? { minor: 0n, advance: 0n };
      totals.set(row.currency, { minor: total.minor + BigInt(row.minor), advance: total.advance + BigInt(row.advanceMinor) });
    }
    const { warning } = settlementSchemas["settlements.status"].output.parse(await employmentCall("settlements.status", {}, signal));
    return { warning, balances: [...totals].map(([currency, total]) => ({ currency, minor: total.minor.toString(), advanceMinor: total.advance.toString() })) };
  }, [employmentCall]);

  // «Клиенты»: the month's invoices and payments of the clients.
  // The epoch (a draft saved or an invoice issued in the sheet) makes a new port, so the card and the list read anew.
  const clientMoney = useMemo(() => clientMoneyPort(session, call, employmentCall), [session, call, employmentCall, epoch]);

  // K1c: the contract's invoice series in its card.
  const invoiceSeries = useMemo(() => ({
    async read(contractId: string, signal: AbortSignal) {
      const value = settlementSchemas["invoices.series"].output.parse(await employmentCall("invoices.series", { contractId }, signal));
      return { code: value.code, lastBefore: value.lastBefore, fixed: value.fixed, start: value.start,
        nextReference: value.next ? formatInvoiceNumber(value.next) : null };
    },
    async preview(contractId: string, change: { code: string; lastBefore: { year: number; n: number } | null }) {
      return settlementSchemas["invoices.previewSeries"].output.parse(await call("invoices.previewSeries",
        { contractId, code: change.code, ...change.lastBefore ? { lastBefore: change.lastBefore } : {} }));
    },
    async apply(contractId: string, change: { code: string; lastBefore: { year: number; n: number } | null }, token: string) {
      settlementSchemas["invoices.setSeries"].output.parse(await call("invoices.setSeries",
        { contractId, code: change.code, ...change.lastBefore ? { lastBefore: change.lastBefore } : {}, confirmation: token }));
    },
  }), [call, employmentCall]);

  // «Юридическая оценка» in the contract card, with the registry right (signed files live in the registry).
  const reviewPort = useMemo(() => contractReviewPort((method, input, signal) => employmentCall(method, input, signal ?? new AbortController().signal)),
    [employmentCall]);
  // A requested review tab lasts while the owner stays on «Договоры».
  useEffect(() => {
    if (section !== "contracts" && context.reviewTab) changeContext(current => current.reviewTab ? { ...current, reviewTab: undefined } : current);
  }, [section, context.reviewTab, changeContext]);

  let screen;
  if (isWorkSection(section)) {
    const registry = session.scopes.includes("registry");
    const time = session.scopes.includes("time");
    const { session: sourceSession, ...options } = work ?? {};
    const workProps = {
      screen: section, sessionId, showHeading: false, rpc: workRpc, onRegistryChange: () => { markRegistryChanged(session); setRegistryRevision(value => value + 1); },
      rights: { registry, registryEdit: registry, signedFiles: registry, time, timeEdit: time, taxes: canReadAccounts },
    };
    const workScreen = section === "time" && sourceSession !== session
      ? h(ConnectedWork, { ...workProps, call, clientSelected: !!context.client })
      : h(LedgerWorkScreen, { ...(sourceSession === session ? options : undefined), ...workProps });
    screen = h(WorkSelection.Provider, { value: {
      external: true,
      // Only the bar's month, which follows the registry's time zone; until it is known the server picks the month.
      month: context.period?.id,
      employmentCall: registry ? employmentCall : undefined,
      accountChoices: canReadAccounts ? accountChoices : undefined,
      clientBalances: canReadAccounts ? clientBalances : undefined,
      invoiceSeries: canReadAccounts ? invoiceSeries : undefined,
      clientMoney: canReadAccounts ? clientMoney : undefined,
      newInvoice: sheetAllowed(session.scopes) ? () => setSheet(true) : undefined,
      openSection: navigate,
      contractReview: registry ? reviewPort : undefined,
      reviewTab: context.reviewTab,
      contractId: context.contract?.id,
      timeTab: context.timeTab,
      clearTimeTab: () => setContext(current => current.timeTab ? { ...current, timeTab: undefined } : current),
      setUnsaved,
      settingsLink,
      selectContract: contract => setContext({ ...context, contract: contract && { id: contract.id, label: contract.reference } }),
      selection: { client: context.client?.id ?? "", project: context.project?.id ?? "" },
      select: (next, names) => setContext({ ...context,
        client: names.client ? { id: next.client, label: names.client } : undefined,
        contract: next.client === context.client?.id ? context.contract : undefined,
        project: names.project ? { id: next.project, label: names.project } : undefined,
      }),
    } }, workScreen);
    // The wide dashboard, W8: «Клиенты» and «Договоры» carry the chosen contract's month beside them — «Счета» only by
    // the contracts, the client's card shows its debt itself. Nothing without a contract with settlements.
    const neighbours = (section === "clients" || section === "contracts") && registry && context.client && context.contract && context.account
      ? h(WorkNeighbours, { call, clientId: context.client.id, contractId: context.contract.id, month: context.period?.id ?? defaultMonth(),
        revision: registryRevision + epoch, show: section === "clients" ? ["month", "expenses"] as const : ["invoices", "month", "expenses"] as const, navigate })
      : null;
    screen = h(WidePage, { near: neighbours }, screen);
  } else {
    const Screen = screens[section];
    screen = Screen
      // The epoch changes when the sheet «Новый счёт» saved a draft or issued an invoice: the screen reads anew.
      ? h(Screen, { key: `${section}:${epoch}`, session, context, setContext, navigate, call })
      : h("p", { role: "status" }, "Этот раздел недоступен.");
  }

  const titleId = sessionId + "-section";
  const actions = onLogout && h("div", { key: "session", className: "ledger-session-actions" },
    h(Button, { rank: "secondary", type: "button", onClick: onLogout }, "Выйти"));
  const content = h(LedgerContentHeading.Provider, { key: "screen", value: "h2" }, screen);
  const bar = contextFreeSections.has(section) ? null : h(Fragment, { key: "context" },
    h(ConnectedContextBar, { session, context, setContext: barContext, call, section }),
    pendingContext && h(ConfirmDialog, {
      title: "Несохранённые изменения", confirm: "Открыть без сохранения",
      onCancel: () => { pendingSection.current = undefined; setPendingContext(undefined); },
      onConfirm: () => {
        unsaved.current = false;
        setContext(pendingContext);
        setPendingContext(undefined);
        if (pendingSection.current) navigate(pendingSection.current);
        pendingSection.current = undefined;
      },
    }, h("p", null, "Изменения в форме не сохранены. Открыть другого клиента без сохранения?")));

  const newInvoice = () => sheetAllowed(session.scopes) ? setSheet(true) : navigate("invoices");
  // «Перейти»: ⌘K or Ctrl+K while the focus is in Ledger, «/» while the owner is not typing. Heard on Ledger's own root:
  // Ledger shares its document with BB, whose keys stay BB's.
  const onKeyDown = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: EventTarget; preventDefault(): void; stopPropagation(): void }) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const typing = !!target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    if (goto || sheet || target?.closest("dialog") || !gotoKey({ key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, typing })) return;
    event.preventDefault();
    event.stopPropagation();
    setGoto(true);
  };
  if (navigation) return h("div", { ref: root, className: "ledger-app ledger-theme @container min-w-0 bg-background text-foreground", onKeyDown },
    // «Новый счёт» opens the sheet from any screen; a session that may not issue invoices is led to «Счета», as before.
    h(TopBar, { area: areaOf(section), busy: h(BusyLine, { inFlight: client.inFlight }), action: h(Fragment, null,
      h(Button, { rank: "secondary", type: "button", "aria-keyshortcuts": "Meta+K Control+K /", onClick: () => setGoto(true) },
        "Перейти", h("kbd", { className: "ledger-topbar-kbd", "aria-hidden": true }, "⌘K")),
      h(Button, { rank: "primary", type: "button", onClick: newInvoice }, newInvoiceIcon, "Новый счёт")) }),
    goto && h(ConnectedGoto, { session, call, context, openWith, navigate, newInvoice, onClose: () => setGoto(false),
      afterChoose: () => root.current?.querySelector<HTMLElement>("main")?.focus() }),
    sheet && h(ConnectedInvoiceSheet, { session, context, setContext, navigate, call, onClose: changed => {
      setSheet(false);
      if (changed) setEpoch(value => value + 1);
    } }),
    h("main", { className: "ledger-main", "aria-labelledby": titleId, tabIndex: -1, "data-section-title": sectionTitles[section] },
      h(PageHead, { titleId, area: areaOf(section), section, actions }),
      h(SubNav, { area: areaOf(section), section, onNavigate: navigate }),
      bar,
      h("div", { className: "ledger-content ledger-page-content" }, h(UndoContext.Provider, { value: undo }, content)),
    ),
    h(UndoBar, { undo }),
  );

  return h("div", { ref: root, className: "ledger-app" },
    h(LedgerShell, {
      section, onNavigate: navigate, client: context.client?.label ?? "Клиент не выбран",
      period: context.period?.label ?? "Период не выбран",
      children: [actions, bar, content],
    }),
  );
}
