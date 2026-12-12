// «С прошлого визита» (docs/specs/2026-12-13-ui-since-visit-design.md): the card's rows as the owner reads them.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { VisitChange } from "../../src/core/visits/contract.ts";
import { visitRows } from "../../src/ui/visit/model.ts";

const nb = " ";

test("a figure that moved: its name with the region, the signed difference, what it was and is, where it lives", () => {
  const changes: VisitChange[] = [
    { kind: "figure", id: "free:ES", currency: "EUR", beforeMinor: "120000", afterMinor: "154000", deltaMinor: "34000" },
    { kind: "figure", id: "accounts:RU", currency: "RUB", beforeMinor: "5000000", afterMinor: "4680000", deltaMinor: "-320000" },
    { kind: "figure", id: "forecast:ES", currency: "EUR", beforeMinor: "30000", afterMinor: "-20000", deltaMinor: "-50000" },
  ];
  assert.deepEqual(visitRows(changes), [
    { key: "free:ES", label: "Свободно · Испания", value: `+340,00${nb}€`, note: `было 1${nb}200,00${nb}€, стало 1${nb}540,00${nb}€`, tone: "up", target: "cashflow" },
    { key: "accounts:RU", label: "На счетах · Россия", value: `−3${nb}200,00${nb}₽`, note: `было 50${nb}000,00${nb}₽, стало 46${nb}800,00${nb}₽`, tone: "down", target: "accounts" },
    { key: "forecast:ES", label: "Прогноз на квартал · Испания", value: `−500,00${nb}€`, note: `было 300,00${nb}€, стало −200,00${nb}€`, tone: "down", target: "forecast" },
  ]);
});

test("operations and the counts of «Требует внимания»: the difference and what there is now", () => {
  const changes: VisitChange[] = [
    { kind: "count", id: "operations", before: 100, after: 112, delta: 12 },
    { kind: "count", id: "transfers", before: 3, after: 1, delta: -2 },
    { kind: "count", id: "radar", before: 0, after: 1, delta: 1 },
  ];
  assert.deepEqual(visitRows(changes), [
    { key: "operations", label: "Новые операции", value: "+12", note: "всего 112", tone: "neutral", target: "personal" },
    { key: "transfers", label: "Переводы между своими счетами", value: "−2", note: "было 3, стало 1", tone: "neutral", target: "transfers" },
    { key: "radar", label: "Очередь радара", value: "+1", note: "было 0, стало 1", tone: "neutral", target: "radar" },
  ]);
  assert.deepEqual(visitRows([{ kind: "count", id: "operations", before: 100, after: 97, delta: -3 }]),
    [{ key: "operations", label: "Операции по счетам", value: "−3", note: "всего 97", tone: "neutral", target: "personal" }]);
  assert.deepEqual(visitRows([]), []);
});
