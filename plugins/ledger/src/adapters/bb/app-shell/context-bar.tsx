import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { settlement } from "../../../core/registry/model.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { ContextBar } from "../../../ui/context-bar/index.tsx";
import { monthTitle } from "../../../ui/kit/dates.ts";
import type { LedgerSession } from "../client/index.ts";
import { registrySchema, type RegistryCatalog } from "./registry-catalog.ts";
import { taxpayerChoices } from "../../../core/workspace/taxpayers.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import type { LedgerContext, LedgerScreenProps } from "./index.ts";

type Settlement = z.output<typeof settlement>;
type Loaded = { catalog: RegistryCatalog; settlements: ReadonlyMap<string, Settlement | null>; problems: string[] };
type BarState = { status: "loading" } | { status: "ready"; value: Loaded } | { status: "error" };
type Props = Pick<LedgerScreenProps, "session" | "context" | "setContext" | "call">;

/** Sections about the taxpayer rather than a client, and the period they page by. */
export const reportingPeriods: Partial<Record<LedgerSection, "quarter" | "year">> = { tax: "year", quarter: "quarter", archive: "year" };

// One read per session and registry revision: the bar remounts with every route, the registry does not change with it.
const revisions = new WeakMap<LedgerSession, number>();
const listeners = new Set<() => void>();
const reads = new WeakMap<LedgerSession, { revision: number; promise: Promise<Loaded> }>();

/** Called after a registry write in this session; the bar reads the registry again. */
export function markRegistryChanged(session: LedgerSession) {
  revisions.set(session, (revisions.get(session) ?? 0) + 1);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function contourLabel(contour?: string) {
  return contour === "employment" ? "Трудовой договор" : contour === "autonomo" ? "Autónomo" : undefined;
}

/** The settlement month a section opens on in the registry's accounting time zone. */
export function defaultMonth(timeZone?: string) {
  return civilDay(new Date(), timeZone ?? "Europe/Moscow").slice(0, 7);
}

async function readRegistry(call: Props["call"]): Promise<Loaded> {
  const catalog = registrySchema.parse(await call("workspace.registry", {}));
  const contracts = catalog.contracts.flatMap(row => row.kind === "contract" ? [row] : []);
  // One contract that cannot be read does not take the clients and the month with it.
  const results = await Promise.allSettled(contracts.map(async row => settlement.nullable().parse(
    await call("registry.settlementForContract", { clientId: row.clientId, contractId: row.id }))));
  const settlements = new Map<string, Settlement | null>();
  const problems: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") settlements.set(contracts[index].id, result.value);
    else problems.push(`Не удалось прочитать расчёты договора «${contracts[index].reference}».`);
  });
  return { catalog, settlements, problems };
}

function sessionRead(session: LedgerSession, revision: number, call: Props["call"]) {
  const known = reads.get(session);
  if (known?.revision === revision) return known.promise;
  const promise = readRegistry(call);
  // A failed read is not kept: the next mount tries again.
  promise.catch(() => { if (reads.get(session)?.promise === promise) reads.delete(session); });
  reads.set(session, { revision, promise });
  return promise;
}

/**
 * Loads the registry once per session for the bar, chooses the only autónomo client once per session and a
 * client's only contract and project, and keeps the account and month in the shared context.
 */
/** The registry as the bar read it for this session and revision: screens share the one read. */
export function sessionRegistry(session: LedgerSession, call: Props["call"]) {
  return sessionRead(session, revisions.get(session) ?? 0, call).then(value => value.catalog);
}

/** The registry and the contracts' settlements from the same read. */
export function sessionSettlements(session: LedgerSession, call: Props["call"]) {
  return sessionRead(session, revisions.get(session) ?? 0, call);
}

export function ConnectedContextBar({ session, context, setContext, call, section }: Props & { section?: LedgerSection }) {
  const canRead = session.scopes.includes("registry");
  const revision = useSyncExternalStore(subscribe, () => revisions.get(session) ?? 0);
  const [state, setState] = useState<BarState>({ status: "loading" });

  useEffect(() => {
    if (!canRead) return;
    let current = true;
    sessionRead(session, revision, call).then(
      value => { if (current) setState({ status: "ready", value }); },
      () => { if (current) setState({ status: "error" }); },
    );
    return () => { current = false; };
  }, [call, canRead, revision, session]);

  const loaded = state.status === "ready" ? state.value : undefined;
  const catalog = loaded?.catalog;
  const settlements = useMemo(() => loaded?.settlements ?? new Map<string, Settlement | null>(), [loaded]);
  const clients = useMemo(() => catalog?.clients.flatMap(row => row.kind === "client" ? [{ id: row.id, label: row.name }] : []) ?? [],
    [catalog]);
  const contractsOf = useCallback((clientId?: string) => catalog?.contracts.flatMap(row =>
    row.kind === "contract" && row.clientId === clientId ? [{ id: row.id, label: row.reference }] : []) ?? [], [catalog]);
  /** A client's projects; with no client, every project named with its client. */
  const projectsOf = useCallback((clientId?: string) => catalog?.projects.flatMap(row => {
    if (row.kind !== "project" || (clientId !== undefined && row.clientId !== clientId)) return [];
    const owner = clientId === undefined ? clients.find(item => item.id === row.clientId)?.label : undefined;
    return [{ id: row.id, label: owner ? `${row.name} · ${owner}` : row.name, clientId: row.clientId }];
  }) ?? [], [catalog, clients]);
  const month = context.period?.id ?? defaultMonth(catalog?.timeZone);
  const taxpayers = useMemo(() => catalog ? taxpayerChoices(catalog, settlements) : { options: [], auto: undefined }, [catalog, settlements]);
  const reporting = section ? reportingPeriods[section] : undefined;

  // Fill what can be decided without asking. The update reads the current context, so a choice made while this
  // effect was pending is kept, and the once-per-session automatic client is remembered in the session context.
  useEffect(() => {
    if (canRead && state.status === "loading") return;
    let autoClient: { id: string; label: string } | undefined;
    if (catalog && !context.autoChecked) {
      const autonomo = [...new Set(catalog.contracts.flatMap(row =>
        row.kind === "contract" && settlements.get(row.id)?.contour === "autonomo" ? [row.clientId] : []))];
      autoClient = autonomo.length === 1 ? clients.find(item => item.id === autonomo[0]) : undefined;
    }
    setContext(current => {
      const next: { -readonly [K in keyof LedgerContext]: LedgerContext[K] } = { ...current };
      if (!next.period) next.period = { id: month, label: monthTitle(month) };
      // The taxpayer is chosen once, from the only autónomo business; clients and projects do not change it.
      if (catalog && !next.business && taxpayers.auto) {
        const business = taxpayers.options.find(item => item.id === taxpayers.auto);
        if (business) next.business = business;
      }
      if (catalog && !next.autoChecked) {
        next.autoChecked = true;
        if (!next.client && autoClient) next.client = autoClient;
      }
      const contracts = contractsOf(next.client?.id);
      if (next.client && !next.contract && contracts.length === 1) next.contract = contracts[0];
      const projects = next.client ? projectsOf(next.client.id) : [];
      if (next.client && !next.project && projects.length === 1) next.project = { id: projects[0].id, label: projects[0].label };
      const binding = next.contract && settlements.get(next.contract.id);
      next.account = binding ? { id: binding.accountId, label: `${binding.accountId} · ${binding.currency}` } : undefined;
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  }, [canRead, state.status, catalog, settlements, clients, contractsOf, projectsOf, context, month, setContext, taxpayers]);

  const projects = projectsOf(context.client?.id);
  const projectName = (id: string) => catalog?.projects.flatMap(row => row.kind === "project" && row.id === id ? [row.name] : [])[0];
  const problems = [...(state.status === "error" ? ["Не удалось загрузить реестр для строки контекста."] : []), ...loaded?.problems ?? []];
  return <ContextBar
    clients={clients} clientId={context.client?.id}
    onClient={id => {
      const client = clients.find(item => item.id === id);
      setContext({ period: context.period, autoChecked: context.autoChecked, business: context.business, client });
    }}
    contracts={contractsOf(context.client?.id)} contractId={context.contract?.id}
    onContract={id => setContext({ ...context, contract: contractsOf(context.client?.id).find(item => item.id === id), account: undefined })}
    account={context.account?.label}
    contour={contourLabel(context.contract && settlements.get(context.contract.id)?.contour)}
    unconfigured={!!catalog && !!context.contract && settlements.has(context.contract.id) && !settlements.get(context.contract.id)}
    projects={projects} projectId={context.project?.id}
    projectPrompt={!context.client ? "Выберите проект" : projects.length > 1 ? "Все проекты" : undefined}
    onProject={id => {
      const project = projects.find(item => item.id === id);
      if (!project) return setContext({ ...context, project: undefined });
      // Choosing a project chooses its client, as the former project selector did.
      const owner = clients.find(item => item.id === project.clientId);
      const sameClient = owner?.id === context.client?.id;
      setContext({ ...context, client: owner, contract: sameClient ? context.contract : undefined,
        account: sameClient ? context.account : undefined,
        project: { id: project.id, label: projectName(project.id) ?? project.label } });
    }}
    month={month}
    period={reporting ?? "month"}
    taxpayers={reporting ? { options: taxpayers.options, id: context.business?.id,
      onChange: id => setContext({ ...context, business: taxpayers.options.find(item => item.id === id) }) } : undefined}
    onMonth={id => setContext({ ...context, period: { id, label: monthTitle(id) } })}
    problems={problems} />;
}
