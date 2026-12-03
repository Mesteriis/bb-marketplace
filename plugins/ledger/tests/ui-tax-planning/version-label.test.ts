import assert from "node:assert/strict";
import { test } from "node:test";
import { versionLabel } from "../../src/ui/tax-planning/amounts.ts";

// The versions table names a forecast by its period's end, its scenario and the day it was saved, as people read dates.
test("версия прогноза: дата периода, сценарий и день записи без технической метки времени", () => {
  const version = { result: { period: { through: "2026-09-30" } }, selection: { on: "2026-09-30" }, scenario: null,
    recordedAt: "2026-12-03T06:04:43.752Z" } as never;
  assert.equal(versionLabel(version), "30.09.2026 · Базовый прогноз · записана 03.12.2026");
  const scenario = { result: { period: null }, selection: { on: "2026-06-30" }, scenario: { reason: "Сценарий стенда" },
    recordedAt: "2026-07-01T00:00:00.000Z" } as never;
  assert.equal(versionLabel(scenario), "30.06.2026 · Сценарий стенда · записана 01.07.2026");
});
