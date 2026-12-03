import assert from "node:assert/strict";
import { test } from "node:test";
import { reportingSelection, taxpayerChoices, taxpayerProjects } from "../../src/core/workspace/taxpayers.ts";

const registry = {
  businesses: [
    { kind: "business", id: "own", name: "Своя компания" },
    { kind: "business", id: "salary", name: "Трудовой доход" },
  ],
  clients: [
    { kind: "client", id: "alfa", businessId: "own", name: "Альфа" },
    { kind: "client", id: "beta", businessId: "own", name: "Бета" },
    { kind: "client", id: "employer", businessId: "salary", name: "Работодатель" },
    { kind: "client", id: "gamma", businessId: "own", name: "Гамма" },
  ],
  contracts: [
    { kind: "contract", id: "alfa-deal", clientId: "alfa", reference: "A-1" },
    { kind: "contract", id: "beta-deal", clientId: "beta", reference: "B-1" },
    { kind: "contract", id: "job", clientId: "employer", reference: "T-1" },
    { kind: "contract", id: "rub-deal", clientId: "gamma", reference: "Г-1" },
  ],
  projects: [
    { kind: "project", id: "alfa-main", clientId: "alfa", name: "Альфа основной" },
    { kind: "project", id: "beta-main", clientId: "beta", name: "Бета основной" },
    { kind: "project", id: "job-tasks", clientId: "employer", name: "Работа" },
    { kind: "project", id: "gamma-main", clientId: "gamma", name: "Гамма основной" },
  ],
} as never;
const settlements = new Map([
  ["alfa-deal", { clientId: "alfa", contractId: "alfa-deal", contour: "autonomo", currency: "EUR", accountId: "BBVA" }],
  ["beta-deal", null],
  ["rub-deal", { clientId: "gamma", contractId: "rub-deal", contour: "autonomo", currency: "RUB", accountId: "TINK" }],
  ["job", { clientId: "employer", contractId: "job", contour: "employment", currency: "RUB", accountId: "SBER" }],
]) as never;

test("налогоплательщики: все предприниматели, autónomo выбран сам, если он один", () => {
  assert.deepEqual(taxpayerChoices(registry, settlements), {
    options: [{ id: "own", label: "Своя компания" }, { id: "salary", label: "Трудовой доход" }],
    auto: "own",
  });
  const twoAutonomo = new Map([...settlements as Map<string, unknown>,
    ["job", { clientId: "employer", contractId: "job", contour: "autonomo", currency: "EUR", accountId: "SBER" }]]) as never;
  assert.equal(taxpayerChoices(registry, twoAutonomo).auto, undefined);
});

test("проекты пакета — по договорам autónomo предпринимателя в евро, не по выбранному клиенту", () => {
  assert.deepEqual(taxpayerProjects(registry, settlements, "own"), [{ id: "alfa-main", label: "Альфа основной · Альфа", accounts: ["BBVA"] }]);
  assert.deepEqual(taxpayerProjects(registry, settlements, "salary"), []);
});

// workspace.reporting answers for a taxpayer with settlements only through one of its autónomo contracts; called with
// no selection it lists the taxpayers without settlements.
test("отчётность предпринимателя читается через его договор autónomo, евро первым", () => {
  assert.deepEqual(reportingSelection(registry, settlements, "own"), { clientId: "alfa", contractId: "alfa-deal" });
  const roublesOnly = new Map([...settlements as Map<string, unknown>, ["alfa-deal", null]]) as never;
  assert.deepEqual(reportingSelection(registry, roublesOnly, "own"), { clientId: "gamma", contractId: "rub-deal" });
  assert.equal(reportingSelection(registry, settlements, "salary"), undefined);
  assert.equal(reportingSelection(registry, settlements, "unknown"), undefined);
});
