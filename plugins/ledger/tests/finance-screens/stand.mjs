import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { createLedgerClient } from "../../src/adapters/bb/client/index.ts";
import {
  InvoiceYearPanel, MonthClosePanel, QuarterExportPanel, TaxArchivePanel, TaxPlanningPanel,
} from "../../src/adapters/bb/finance-screens/index.ts";

const client = createLedgerClient({
  pluginId: "makosh-ledger", origin: location.origin,
  rpc: { async call(method, input) {
    const response = await fetch("/rpc", { method: "POST", body: JSON.stringify({ method, input }) });
    return response.json();
  } },
});
const scope = { projectId: "test-project", taxpayerId: "test-tax", year: 2026, quarter: 4 };
const common = { client, clientId: "customer", contract: { id: "itq", clientId: "customer" } };

function Stand() {
  const [projectId, setProject] = useState(scope.projectId);
  const control = (label, onClick) => h("button", { onClick }, label);
  return h("main", null,
    control("Войти", () => void client.unlock("A".repeat(43))),
    control("Выйти", () => void client.logout()),
    control("Сменить проект", () => setProject("another")),
    h(QuarterExportPanel, { client, request: { ...scope, projectId, id: "quarter-first", accounts: [], questions: [] } }),
    h(InvoiceYearPanel, { client, contract: common.contract, showImported: false, year: 2026, onYear: () => {},
      issuedArchive: "test-archive", payable: [] }),
    h(MonthClosePanel, { ...common, month: "2026-11", compensations: [], projectName: id => id }),
    h(TaxArchivePanel, { client, taxpayerId: scope.taxpayerId, periodId: "test-period" }),
    h(TaxPlanningPanel, { client, taxpayerId: scope.taxpayerId, periods: [{ label: "IV квартал", on: "2026-12-31" }], year: 2026, today: "2026-12-01" }));
}

createRoot(document.getElementById("root")).render(h(Stand));
