// «С прошлого визита» of «Обзор»: once the screen has read its figures they are told to the server (`visits.open`),
// which keeps them and answers what moved since the visit before. Asked once an opening: the card is of the moment the
// owner came, it does not follow the background.
import { useEffect, useRef, useState } from "react";
import type { CashflowView } from "../../../core/cashflow/contract.ts";
import type { ForecastView } from "../../../core/forecast/contract.ts";
import { visitsRpcSchemas, type VisitChange } from "../../../core/visits/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { momentText } from "../../../ui/kit/moments.ts";
import type { AttentionId, AttentionSource } from "../../../ui/overview/attention-model.ts";
import { SinceVisit } from "../../../ui/visit/index.tsx";
import { visitRows, type VisitTarget } from "../../../ui/visit/model.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The quarter's end on «Обзор»: the forecast's third month. */
const quarterRow = 2;
const settled = (data: { status: string }) => data.status !== "loading";

/** What the screen read, in the server's own figures; a source that failed or has no figure is left out. */
export function seenOnOverview(cash: Resource<CashflowView>, forecast: Resource<ForecastView>, attention: readonly AttentionSource[]) {
  const regions = [["ES", "spain"], ["RU", "russia"]] as const;
  const figures = regions.flatMap(([id, key]) => {
    const money = cash.status === "ready" ? cash.value[key] : undefined;
    const envelope = (name: "free" | "accounts") => {
      const minor = money?.envelopes.find(row => row.id === name)?.minor;
      return money && typeof minor === "string" ? [{ id: `${name}:${id}` as const, minor, currency: money.currency }] : [];
    };
    const base = forecast.status === "ready" ? forecast.value[id].base : undefined;
    // The forecast rolls with the month: its row's month goes with the sum, so a new month is not read as a change.
    const row = base?.rows[quarterRow];
    return [...envelope("free"), ...envelope("accounts"),
      ...base && row && typeof row.endMinor === "string" ? [{ id: `forecast:${id}` as const, minor: row.endMinor, currency: base.currency, month: row.month }] : []];
  });
  return { figures, counts: attention.flatMap(source => source.data.status === "ready" ? [{ id: source.id, count: source.data.value }] : []) };
}

export function ConnectedSinceVisit({ call, cash, forecast, attention, navigate, openAttention }: Pick<LedgerScreenProps, "call" | "navigate"> & {
  cash: Resource<CashflowView>; forecast: Resource<ForecastView>;
  attention: readonly AttentionSource[]; openAttention(id: AttentionId): void;
}) {
  const [told, setTold] = useState<{ since: string; changes: VisitChange[] } | null>(null);
  const asked = useRef(false);
  const ready = settled(cash) && settled(forecast) && attention.every(source => settled(source.data));
  useEffect(() => {
    // Without the money there is nothing to keep: a failed read is not a visit.
    if (!ready || asked.current || cash.status !== "ready") return;
    asked.current = true;
    let shown = true;
    void (async () => {
      try {
        const answer = visitsRpcSchemas["visits.open"].output.parse(await call("visits.open", seenOnOverview(cash, forecast, attention)));
        if (shown && answer.since && answer.changes.length) setTold({ since: answer.since, changes: answer.changes });
      } catch {
        // The card is a convenience: «Обзор» is not held or marked by its failure.
      }
    })();
    return () => { shown = false; };
  }, [ready, cash.status]);
  if (!told) return null;
  const sections: Record<Exclude<VisitTarget, AttentionId>, Parameters<LedgerScreenProps["navigate"]>[0]> = { cashflow: "cashflow", accounts: "accounts", forecast: "forecast", personal: "personal" };
  return <SinceVisit when={momentText(told.since, new Date().toISOString())} rows={visitRows(told.changes)}
    onOpen={target => target in sections ? navigate(sections[target as keyof typeof sections]) : openAttention(target as AttentionId)}
    onHide={() => {
      setTold(null);
      void call("visits.dismiss", {}).catch(() => undefined);
    }} />;
}
