import { createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TaxPlanningScreen } from "../../src/ui/tax-planning/index.ts";

const call = (method, input) => window.planning(method, input);
const taxpayerId = "autoname";

function Stand() {
  const [data, setData] = useState({ status: "loading" });
  async function refresh() {
    const [profiles, scenarios, versions, calendar] = await Promise.all(
      ["profiles", "scenarios", "forecasts", "calendar"].map(method => call(method, { taxpayerId })),
    );
    setData({ status: "ready", profiles, scenarios, versions: versions.items, calendar });
  }
  useEffect(() => { refresh().catch(error => setData({ status: "error", message: error.message })); }, []);
  const operations = {
    preview: input => call("preview", input),
    getForecast: input => call("getForecast", input),
    compare: input => call("compare", input),
  };
  if (!new URLSearchParams(location.search).has("readonly")) {
    operations.write = Object.fromEntries(["saveProfile", "saveScenario", "saveForecast"].map(method => [method, async input => {
      const result = await call(method, input);
      await refresh();
      return result;
    }]));
  }
  return h(TaxPlanningScreen, {
    taxpayerId, data, operations,
    newId: () => "ui-" + crypto.getRandomValues(new Uint32Array(2)).join("-"),
    periods: [
      { on: "2026-03-31", label: "I квартал 2026" },
      { on: "2026-09-30", label: "III квартал 2026" },
      { on: "2027-03-31", label: "I квартал 2027" },
    ],
  });
}
createRoot(document.getElementById("root")).render(h(Stand));
