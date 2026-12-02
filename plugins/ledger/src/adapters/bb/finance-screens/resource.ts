import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { LedgerScope } from "../access/index.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { accessStatus } from "../../../ui/billing-archive/controls.ts";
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

export function useFinanceData<T>(load: () => Promise<T>) {
  const [data, setData] = useState<Resource<T>>({ status: "loading" });
  const sequence = useRef(0);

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
