import type { AccountingSelection } from "../reconciliation/accounting.ts";
import { createElement as h, useRef } from "react";
import { z } from "zod";
import * as tax from "../../../core/tax-planning/model.ts";
import { TaxPlanningScreen, type TaxPlanningOperations, type TaxPeriodOption } from "../../../ui/tax-planning/index.ts";
import { taxPlanningView } from "../../../core/workspace/reporting-years.ts";
import { taxPayments } from "./tax-payments.ts";
import { FinanceBoundary, useFinanceData } from "./resource.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";

/** `periods` are all the taxpayer's periods; the year chosen in the context bar and today pick the ones shown. */
type PlanningPanelProps = { client: FinanceClient; taxpayerId: string; periods: readonly TaxPeriodOption[]; year: number; today: string;
  bankAccounts?: readonly string[]; context?: AccountingSelection };

export function TaxPlanningPanel({ client, ...props }: PlanningPanelProps) {
  return h(FinanceBoundary, {
    client, scope: "archive", selection: JSON.stringify([props.taxpayerId, props.periods, props.year, props.today, props.context, props.bankAccounts]),
    render: rpc => h(PlanningData, { ...props, rpc }),
  });
}

function PlanningData({ rpc, taxpayerId, periods, year, today, bankAccounts = [], context }: Omit<PlanningPanelProps, "client"> & { rpc: FinanceRpc }) {
  const pageCount = useRef(1);
  const scope = { taxpayerId };
  const { data, refresh } = useFinanceData(async () => {
    const [profiles, scenarios, calendar, notices] = await Promise.all([
      rpc("taxPlanning.profiles", scope, z.array(tax.profile)),
      rpc("taxPlanning.scenarios", scope, z.array(tax.scenario)),
      // Every saved deadline: the table lists the open ones whatever year is chosen.
      rpc("taxPlanning.calendar", scope, z.array(tax.calendarEntry)),
      rpc("taxPlanning.notifications", scope, z.array(tax.notice)),
    ]);
    requireSelection(profiles.every(row => row.taxpayerId === taxpayerId) && scenarios.every(row => row.taxpayerId === taxpayerId));
    const versions: tax.SavedForecast[] = [];
    let after: number | null = 0;
    for (let pageNumber = 0; after !== null && pageNumber < pageCount.current; pageNumber++) {
      const page: z.output<typeof tax.forecastList> = await rpc("taxPlanning.forecasts", { ...scope, after, limit: 100 }, tax.forecastList);
      requireSelection(page.items.every(row => row.selection.taxpayerId === taxpayerId) && (page.next === null || page.next > after));
      versions.push(...page.items);
      after = page.next;
    }
    return { profiles, scenarios, calendar, notices, versions, hasMore: after !== null };
  });

  function verifySelection(input: tax.Selection) {
    requireSelection(input.taxpayerId === taxpayerId && periods.some(period => period.on === input.on));
  }

  function verifyVersion(id: string) {
    const record = data.status === "ready" && data.value.versions.find(item => item.id === id);
    requireSelection(!!record);
    return record;
  }

  const operations: TaxPlanningOperations = {
    async preview(input) {
      verifySelection(input);
      const result = await rpc("taxPlanning.preview", input, tax.forecast);
      verifySelection(result.selection);
      return result;
    },
    async getForecast(input) {
      verifyVersion(input.id);
      const result = await rpc("taxPlanning.getForecast", input, tax.savedForecast.nullable());
      if (result) requireSelection(result.selection.taxpayerId === taxpayerId && result.id === input.id);
      return result;
    },
    compare(input) {
      verifyVersion(input.id);
      return rpc("taxPlanning.compare", tax.compare.parse({ ...input, clientId: context?.clientId }), tax.comparisonResult);
    },
    payments: taxPayments(rpc, bankAccounts, verifyVersion, context),
    write: {
      async acknowledge(id) {
        requireSelection(data.status === "ready" && data.value.notices.some(item => item.id === id));
        requireSelection(await rpc("taxPlanning.acknowledge", { taxpayerId, id }, z.boolean()));
        await refresh();
      },
      async closeProfile(input) {
        requireSelection(input.taxpayerId === taxpayerId && data.status === "ready" &&
          data.value.profiles.some(row => row.id === input.id && row.endsBefore === null));
        const result = await rpc("taxPlanning.closeProfile", tax.closeProfile.parse(input), tax.profile);
        requireSelection(result.taxpayerId === taxpayerId && result.id === input.id && result.endsBefore === input.endsBefore);
        await refresh();
      },
      async saveProfile(input) {
        requireSelection(input.taxpayerId === taxpayerId);
        const result = await rpc("taxPlanning.saveProfile", input, tax.profile);
        requireSelection(result.taxpayerId === taxpayerId && result.id === input.id);
        await refresh();
        return result;
      },
      async saveScenario(input) {
        requireSelection(input.taxpayerId === taxpayerId);
        const result = await rpc("taxPlanning.saveScenario", input, tax.scenario);
        requireSelection(result.taxpayerId === taxpayerId && result.id === input.id);
        await refresh();
        return result;
      },
      async saveForecast(input) {
        verifySelection(input);
        const result = await rpc("taxPlanning.saveForecast", input, tax.savedForecast);
        verifySelection(result.selection);
        requireSelection(result.id === input.id);
        await refresh();
        return result;
      },
    },
  };

  const view = taxPlanningView({ dates: periods.map(period => period.on), year, today,
    entries: data.status === "ready" ? data.value.calendar : [],
    overdue: data.status === "ready" ? data.value.notices.filter(notice => notice.status === "overdue").map(notice => notice.forecastId) : [] });
  return h(TaxPlanningScreen, {
    taxpayerId, periods: periods.filter(period => view.periods.includes(period.on)), operations, newId: () => crypto.randomUUID(),
    data: data.status === "ready" ? {
      status: "ready", ...data.value, calendar: view.deadlines, moreVersions: data.value.hasMore ? async () => {
        rpc.assertCurrent();
        pageCount.current++;
        await refresh();
      } : undefined,
    } : data,
  });
}
