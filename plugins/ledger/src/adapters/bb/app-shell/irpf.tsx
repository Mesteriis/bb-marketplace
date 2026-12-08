import { useEffect, useRef, useState } from "react";
import { irpfRpcSchemas as schemas } from "../../../core/irpf/contract.ts";
import { opportunityRpcSchemas } from "../../../core/radar/opportunity-contract.ts";
import { russiaTaxRpcSchemas } from "../../../core/russia-tax/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { IrpfScreen } from "../../../ui/irpf/index.tsx";
import { radarDeductionLines } from "../../../ui/irpf/model.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refused change, the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «IRPF»: the irpf.* RPC behind the screen. */
export function ConnectedIrpf({ call, session }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">IRPF доступен с правом на архив.</Notice>;
  return <IrpfData call={call} />;
}

function IrpfData({ call }: Pick<LedgerScreenProps, "call">) {
  const [year, setYear] = useState(() => Number(civilDay(new Date(), "UTC").slice(0, 4)));
  const { data: deductions, refresh: refreshDeductions } = useFinanceData(async () =>
    schemas["irpf.deductions"].output.parse(await call("irpf.deductions", { year })));
  const { data: annual, refresh: refreshAnnual } = useFinanceData(async () =>
    schemas["irpf.annual"].output.parse(await call("irpf.annual", { year })));
  const { data: settings, refresh: refreshSettings } = useFinanceData(async () =>
    schemas["irpf.settings"].output.parse(await call("irpf.settings", { year })));
  const { data: residence, refresh: refreshResidence } = useFinanceData(async () =>
    schemas["irpf.residence"].output.parse(await call("irpf.residence", {})).rows);
  const { data: rules, refresh: refreshRules } = useFinanceData(async () =>
    schemas["irpf.rules"].output.parse(await call("irpf.rules", {})));
  const { data: russia, refresh: refreshRussia } = useFinanceData(async () =>
    russiaTaxRpcSchemas["russiaTax.year"].output.parse(await call("russiaTax.year", { year })));
  const { data: cbrRates, refresh: refreshCbrStatus } = useFinanceData(async () =>
    russiaTaxRpcSchemas["russiaTax.rates"].output.parse(await call("russiaTax.rates", {})));
  const { data: family, refresh: refreshFamily } = useFinanceData(async () =>
    schemas["irpf.family"].output.parse(await call("irpf.family", {})));
  // The radar's deductions beside the estimate: read from radar.opportunities, the irpf.* answers stay as they are.
  const { data: radarDeductions, refresh: refreshRadar } = useFinanceData(async () =>
    radarDeductionLines(opportunityRpcSchemas["radar.opportunities"].output.parse(await call("radar.opportunities", {}))));
  const refreshAll = () => Promise.all([refreshDeductions(), refreshAnnual(), refreshSettings(), refreshResidence(), refreshRules(), refreshRussia(),
    refreshFamily(), refreshRadar()]);
  const shown = useRef(year);
  useEffect(() => {
    if (shown.current !== year) void refreshAll();
    shown.current = year;
  }, [year]);

  return <IrpfScreen year={year} setYear={setYear} radarDeductions={radarDeductions} deductions={deductions} annual={annual} settings={settings} residence={residence} russia={russia} rules={rules}
    cbrRates={cbrRates}
    refreshCbrRates={async () => {
      await explained(call("russiaTax.refreshRates", {}));
      await Promise.all([refreshCbrStatus(), refreshRussia(), refreshAnnual()]);
    }}
    previewRule={async rule => schemas["irpf.previewRule"].output.parse(await explained(call("irpf.previewRule", rule)))}
    saveRule={async rule => {
      await explained(call("irpf.saveRule", rule));
      await refreshAll();
    }}
    removeRule={async id => {
      await explained(call("irpf.removeRule", { id }));
      await refreshAll();
    }}
    previewAsset={async input => schemas["irpf.previewAsset"].output.parse(await explained(call("irpf.previewAsset", input)))}
    saveAsset={async input => {
      await explained(call("irpf.saveAsset", input));
      await refreshAll();
    }}
    removeAsset={async id => {
      await explained(call("irpf.removeAsset", { id }));
      await refreshAll();
    }}
    saveSettings={async value => {
      const { warnings } = schemas["irpf.saveSettings"].output.parse(await explained(call("irpf.saveSettings", value)));
      await refreshAll();
      return warnings;
    }}
    saveResidence={async value => {
      await explained(call("irpf.saveResidence", value));
      await refreshAll();
    }}
    previewReopen={async value => schemas["irpf.previewReopen"].output.parse(await explained(call("irpf.previewReopen", { year: value })))}
    reopenYear={async (value, token) => {
      await explained(call("irpf.reopenYear", { year: value, confirmation: token }));
      await refreshAll();
    }}
    family={family}
    saveFamily={async value => {
      await explained(call("irpf.saveFamily", value));
      await refreshAll();
    }}
    saveFiling={async (value, filing) => {
      await explained(call("irpf.saveFiling", { year: value, filing }));
      await refreshAll();
    }} />;
}
