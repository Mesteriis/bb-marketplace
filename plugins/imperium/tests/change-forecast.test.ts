import { afterAll, beforeAll, expect, it } from "vitest";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { compareChangeForecast } from "../src/core/application/forecast/change-forecast.ts";
import { readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import type { ChangeImpact } from "../src/core/domain/pipeline-change-proposal.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";

const core = createRustCore();
beforeAll(() => core.start());
afterAll(() => core.dispose());
const schedule: Parameters<typeof compareChangeForecast>[3] = input => core.call("forecast_pipeline", input);

const card = (key: string, author: number) => ({
  key, title: key, what: key, role: null, label: null, after: [], commands: ["npm test"], covers: [],
  estimate: { author: [author, author, author] as [number, number, number], verify: [[1, 1, 1] as [number, number, number]], finish: [1, 1, 1] as [number, number, number] },
});

const impact: ChangeImpact = { requirements: [], changes: [], interfaces: [], scenarios: [],
  plan: [card("work-0", 118), { ...card("android", 58), after: ["work-0"] }], positions: [
    { key: "work-0", group: "keep", effect: "keep", reason: "Сохраняется" },
    { key: "android", group: "add", effect: "add", reason: "Проверка Android" },
  ], counts: { keep: 1, rework: 0, add: 1, remove: 0 },
};

it("на одном месте сравнивает 120/120 и 180/180 секунд на одном срезе", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(1);
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[0].estimate.author',json('[118,118,118]')) WHERE task_id='plan-1'");
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','1',1,1,'seed')");
    const facts = uow.read(reader => readPipelineForecastFacts(reader, { runIds: ["c1"], asOfMs: 1000, allowed: () => true }));
    const result = await compareChangeForecast(facts.runs[0], impact, 1000, schedule);
    expect(result).toMatchObject({ status: "compared", asOf: 1000, before: {
      p50: { status: "value", remainingMs: 120000, at: 121000 }, p90: { status: "value", remainingMs: 120000, at: 121000 },
    }, after: {
      p50: { status: "value", remainingMs: 180000, at: 181000 }, p90: { status: "value", remainingMs: 180000, at: 181000 },
    }, delta: { p50: 60000, p90: 60000 } });
  } finally { st.close(); }
});

it("без среза F4 срок неизвестен и расчёт не вызывается", async () => {
  expect(await compareChangeForecast(undefined, impact, 1000, () => { throw Error("Нет входных данных"); }))
    .toEqual({ status: "unknown", reason: "forecast_facts_unavailable", asOf: 1000 });
});
