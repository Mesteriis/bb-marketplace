import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { settlement } from "../../../core/registry/model.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { ContextBar } from "../../../ui/context-bar/index.tsx";
import { monthTitle } from "../../../ui/kit/dates.ts";
import { registrySchema, type RegistryCatalog } from "./registry-catalog.ts";
import type { LedgerContext, LedgerScreenProps } from "./index.ts";

type Settlements = ReadonlyMap<string, z.output<typeof settlement> | null>;
type Props = Pick<LedgerScreenProps, "session" | "context" | "setContext" | "call"> & {
  /** The open section: the registry is reread on every section change, as the screens did on mount. */
  section: string;
};

function contourLabel(contour?: string) {
  return contour === "employment" ? "Трудовой договор" : contour === "autonomo" ? "Autónomo" : undefined;
}

/** The settlement month a section opens on, the same default the screens use. */
export function defaultMonth(timeZone?: string) {
  return civilDay(new Date(), timeZone ?? "Europe/Moscow").slice(0, 7);
}

/**
 * Loads the registry once for the bar, chooses the only autónomo client and a client's only contract,
 * and keeps the account and month in the shared context so every section and the details panel agree.
 */
export function ConnectedContextBar({ session, context, setContext, call, section }: Props) {
  const canRead = session.scopes.includes("registry");
  const [catalog, setCatalog] = useState<RegistryCatalog>();
  const [settlements, setSettlements] = useState<Settlements>(new Map());
  const [revision, setRevision] = useState(0);
  const autoChosen = useRef(false);

  useEffect(() => {
    if (!canRead) return;
    let current = true;
    void (async () => {
      const next = registrySchema.parse(await call("workspace.registry", {}));
      const pairs = await Promise.all(next.contracts.flatMap(row => row.kind === "contract" ? [row] : []).map(async row =>
        [row.id, settlement.nullable().parse(await call("registry.settlementForContract",
          { clientId: row.clientId, contractId: row.id }))] as const));
      if (!current) return;
      setCatalog(next);
      setSettlements(new Map(pairs));
    })().catch(() => { /* The bar stays on the month; screens report registry errors themselves. */ });
    return () => { current = false; };
  }, [call, canRead, revision, section]);

  const clients = useMemo(() => catalog?.clients.flatMap(row => row.kind === "client" ? [{ id: row.id, label: row.name }] : []) ?? [],
    [catalog]);
  const contractsOf = useCallback((clientId?: string) => catalog?.contracts.flatMap(row =>
    row.kind === "contract" && row.clientId === clientId ? [{ id: row.id, label: row.reference }] : []) ?? [], [catalog]);
  const projectsOf = useCallback((clientId?: string) => catalog?.projects.flatMap(row =>
    row.kind === "project" && row.clientId === clientId ? [{ id: row.id, label: row.name }] : []) ?? [], [catalog]);
  const month = context.period?.id ?? defaultMonth(catalog?.timeZone);

  // Fill what can be decided without asking: month, the only autónomo client, a single contract, its account.
  // The update reads the current context, so a choice made while this effect was pending is not overwritten.
  useEffect(() => {
    if (canRead && !catalog) return;
    let autoClient: { id: string; label: string } | undefined;
    if (catalog && !autoChosen.current) {
      autoChosen.current = true;
      const autonomo = [...new Set(catalog.contracts.flatMap(row =>
        row.kind === "contract" && settlements.get(row.id)?.contour === "autonomo" ? [row.clientId] : []))];
      autoClient = autonomo.length === 1 ? clients.find(item => item.id === autonomo[0]) : undefined;
    }
    setContext(current => {
      const next: { -readonly [K in keyof LedgerContext]: LedgerContext[K] } = { ...current };
      if (!next.period) next.period = { id: month, label: monthTitle(month) };
      if (!next.client && autoClient) next.client = autoClient;
      const contracts = contractsOf(next.client?.id);
      if (next.client && !next.contract && contracts.length === 1) next.contract = contracts[0];
      const projects = projectsOf(next.client?.id);
      if (next.client && !next.project && projects.length === 1) next.project = projects[0];
      const binding = next.contract && settlements.get(next.contract.id);
      next.account = binding ? { id: binding.accountId, label: `${binding.accountId} · ${binding.currency}` } : undefined;
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  }, [canRead, catalog, settlements, clients, contractsOf, projectsOf, context, month, setContext]);

  return <ContextBar
    clients={clients} clientId={context.client?.id}
    onClient={id => {
      const client = clients.find(item => item.id === id);
      setContext({ period: context.period, client });
    }}
    contracts={contractsOf(context.client?.id)} contractId={context.contract?.id}
    onContract={id => setContext({ ...context, contract: contractsOf(context.client?.id).find(item => item.id === id), account: undefined })}
    account={context.account?.label}
    contour={contourLabel(context.contract && settlements.get(context.contract.id)?.contour)}
    unconfigured={!!catalog && !!context.contract && settlements.has(context.contract.id) && !settlements.get(context.contract.id)}
    projects={projectsOf(context.client?.id)} projectId={context.project?.id}
    onProject={id => setContext({ ...context, project: projectsOf(context.client?.id).find(item => item.id === id) })}
    month={month}
    onMonth={id => setContext({ ...context, period: { id, label: monthTitle(id) } })}
    onRefresh={canRead ? () => setRevision(value => value + 1) : undefined} />;
}
