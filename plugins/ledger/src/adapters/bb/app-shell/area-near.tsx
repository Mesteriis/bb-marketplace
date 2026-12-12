// The neighbours of the «Финансы» and «Налоги» tabs for the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): «Личные финансы», «Подписки» and «Налоги Испании» in a short
// form, each from that screen's own read. They are read after the page's own calls and again after its every burst of
// activity (`usePageActivity`), so two different numbers never stand side by side.
import type { ComponentType, ReactNode } from "react";
import { useMemo } from "react";
import { personalRpcSchemas } from "../../../core/personal/contract.ts";
import { spainTaxRpcSchemas } from "../../../core/spain-tax/contract.ts";
import { subscriptionRpcSchemas } from "../../../core/subscriptions/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { nearPersonal } from "../../../ui/personal/near-model.ts";
import { WatchedNearCard } from "../../../ui/shell/near-watched.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import { WidePage } from "../../../ui/shell/wide-page.ts";
import { monthQuarter } from "../../../ui/spain-tax/model.ts";
import { nearSpainTax } from "../../../ui/spain-tax/near-model.ts";
import { nearSubscriptions } from "../../../ui/subscriptions/near-model.ts";
import "../../../ui/shell/near.css";
import "../../../ui/shell/wide-page.css";
import { defaultMonth } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { nearOf, readFor, usePageActivity, useQuietRead, Watching } from "./work-near.tsx";

type Call = LedgerScreenProps["call"];
export type FinanceNeighbour = "personal" | "subscriptions";

/** The month «Личные финансы» show: the context bar's, or the current one. */
export const financeMonth = (context: LedgerScreenProps["context"]) => context.period?.id ?? defaultMonth();

function PersonalNear({ call, month, revision, navigate }: { call: Call; month: string; revision: number; navigate(section: LedgerSection): void }) {
  const data = useQuietRead(async () => personalRpcSchemas["personal.summary"].output.parse(await call("personal.summary", { month })),
    month, revision, "Итоги месяца не прочитаны.");
  return <WatchedNearCard title="Личные финансы" subject={readFor(data)} data={nearOf(data, nearPersonal)} onOpen={() => navigate("personal")} />;
}

function SubscriptionsNear({ call, revision, navigate }: { call: Call; revision: number; navigate(section: LedgerSection): void }) {
  const data = useQuietRead(async () => subscriptionRpcSchemas["subscriptions.list"].output.parse(await call("subscriptions.list", {})).upcoming,
    "", revision, "Подписки не прочитаны.");
  return <WatchedNearCard title="Подписки" subject={readFor(data)} data={nearOf(data, nearSubscriptions)} onOpen={() => navigate("subscriptions")} />;
}

/** `call` is the page's own, not the watched one: the neighbours' reads do not count as the page's activity. */
export function FinanceNeighbours({ show, ...props }: { call: Call; month: string; revision: number; show: readonly FinanceNeighbour[];
  navigate(section: LedgerSection): void }) {
  return <>
    {show.includes("personal") && <PersonalNear {...props} />}
    {show.includes("subscriptions") && <SubscriptionsNear {...props} />}
  </>;
}

/** «Налоги Испании» of the quarter the screen itself opens on: today's. */
export function TaxNeighbours({ call, revision, navigate }: { call: Call; revision: number; navigate(section: LedgerSection): void }) {
  const { year, quarter } = monthQuarter(civilDay(new Date(), "UTC").slice(0, 7));
  const data = useQuietRead(async () => spainTaxRpcSchemas["spainTax.quarter"].output.parse(await call("spainTax.quarter", { year, quarter })),
    `${year}-${quarter}`, revision, "Квартал не прочитан.");
  return <WatchedNearCard title="Налоги Испании" subject={readFor(data)} data={nearOf(data, nearSpainTax)} onOpen={() => navigate("spainTax")} />;
}

/**
 * A screen with its area's neighbours. The screen's calls are counted; `near` gets the page's own call and the count.
 * With `inside` the screen stands the neighbours itself (in the column of its opened row) and gets them as `near`;
 * otherwise they stand beside it in the page's frame.
 */
export function withNeighbours<P extends LedgerScreenProps>(Screen: ComponentType<P & { near?: ReactNode }>,
  near: (props: LedgerScreenProps, revision: number) => ReactNode, inside = false) {
  return function ScreenWithNeighbours(props: P) {
    const activity = usePageActivity();
    const call = useMemo(() => activity.watch(props.call), [props.call, activity]);
    const cards = props.session.scopes.includes("archive") ? <Watching activity={activity}>{revision => near(props, revision)}</Watching> : null;
    return inside ? <Screen {...props} call={call} near={cards} /> : <WidePage near={cards}><Screen {...props} call={call} /></WidePage>;
  };
}
