// K2b, stage 2: the quiet line of «Налоги Испании» saying where 303 of the quarter comes from.
import assert from "node:assert/strict";
import { test } from "node:test";
import { vatSourceLine } from "../../src/core/spain-tax/source.ts";

test("K2b, этап 2: строка источника 303 — книги; книги с прежним расчётом по причинам; поданная 303; книги не подключены", () => {
  assert.equal(vatSourceLine({ source: "books", sourceReason: null, calculationRows: [], calculationParts: [] }), "Источник: книги учёта");
  assert.equal(vatSourceLine({ source: "books", sourceReason: null, calculationRows: [{ key: "purchase:a", reason: "hint" }, { key: "purchase:b", reason: "hint" },
    { key: "purchase:c", reason: "foreign_currency" }], calculationParts: ["held"] }),
    "Источник: книги учёта; прежним расчётом — режим по подсказке: 2, без суммы в EUR: 1, удержанное списками");
  assert.equal(vatSourceLine({ source: "calculation", sourceReason: "filed", calculationRows: [], calculationParts: [] }), "Источник: прежний расчёт — 303 подана, цифры по составу подачи");
  assert.equal(vatSourceLine({ source: "calculation", sourceReason: "outside" }), "Источник: прежний расчёт — книги учёта не подключены");
  // Small slice 7, item 2: a provisional 303 (in the AEAT archive, the filing not recorded) is not «filed».
  assert.equal(vatSourceLine({ source: "calculation", sourceReason: "filed", unconfirmed: ["303"], calculationRows: [], calculationParts: [] }),
    "Источник: прежний расчёт — предварительный состав по архиву AEAT, подача не подтверждена");
});
