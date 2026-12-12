import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { LedgerScope } from "../access/index.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { accessStatus } from "../../../ui/billing-archive/controls.ts";
import { live } from "../client/live.ts";
import { createFinanceRpc, type FinanceClient, type FinanceRpc } from "./rpc.ts";

export function FinanceBoundary({ client, scope, selection, render }: {
  client: FinanceClient;
  scope: LedgerScope;
  selection: string;
  render: (rpc: FinanceRpc) => ReactNode;
}) {
  const session = useSyncExternalStore(client.subscribe, client.getSession, client.getSession);
  const scopeIdentity = useMemo(() => ({ client, session, scope, selection }), [client, session, scope, selection]);
  const [identity, setIdentity] = useState({ value: scopeIdentity, generation: 0 });
  if (identity.value !== scopeIdentity) {
    setIdentity({ value: scopeIdentity, generation: identity.generation + 1 });
    return null;
  }
  if (!session || !session.scopes.includes(scope)) return accessStatus("denied");
  return h(ActiveFinance, { key: identity.generation, client, session, scope, render });
}

function ActiveFinance({ client, session, scope, render }: {
  client: FinanceClient;
  session: NonNullable<ReturnType<FinanceClient["getSession"]>>;
  scope: LedgerScope;
  render: (rpc: FinanceRpc) => ReactNode;
}) {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const rpc = useMemo(() => createFinanceRpc(client, session, scope, () => active.current), [client, session, scope]);
  return render(rpc);
}

/**
 * `live` — a screen that only reads: it reads again, quietly, when background work changed the data (`client/live.ts`).
 * What is on screen stays until the new answer comes, and stays if that read fails.
 */
export function useFinanceData<T>(load: () => Promise<T>, options?: { live?: boolean }) {
  const [data, setData] = useState<Resource<T>>({ status: "loading" });
  const sequence = useRef(0);
  const latest = useRef(load);
  latest.current = load;

  async function refresh() {
    const started = ++sequence.current;
    try {
      const value = await load();
      if (started === sequence.current) setData({ status: "ready", value });
    } catch (error) {
      if (started === sequence.current) setData({
        status: "error", message: error instanceof Error ? error.message : "Не удалось загрузить данные Ledger.",
      });
    }
  }

  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, []);

  const follows = options?.live === true;
  // Only what is on screen is read again: a signal that comes while the first read runs (or after it failed) starts
  // nothing — that read is the fresh one, and dropping it for a read that may fail would leave «Загрузка…» for good.
  const shown = useRef(false);
  shown.current = data.status === "ready";
  useEffect(() => {
    if (!follows) return;
    return live.subscribe(() => {
      if (!shown.current) return;
      const started = ++sequence.current;
      latest.current().then(value => { if (started === sequence.current) setData({ status: "ready", value }); }, () => undefined);
    });
  }, [follows]);

  return { data, refresh };
}

export function downloadFinanceFile(name: string, contentBase64: string, mediaType: string) {
  const bytes = Uint8Array.from(atob(contentBase64), character => character.charCodeAt(0));
  downloadFinanceBlob(name, new Blob([bytes], { type: mediaType }));
}

export function downloadFinanceBlob(name: string, file: Blob) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/** `useFinanceData` of a screen that only reads: it follows the background changes. */
export function useLiveFinanceData<T>(load: () => Promise<T>) {
  return useFinanceData(load, { live: true });
}
