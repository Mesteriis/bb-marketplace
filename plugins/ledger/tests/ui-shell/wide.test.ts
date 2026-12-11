// Which sections are laid out for the whole width of the pane (the wide dashboard, 11.12.2026). A section joins the
// list with the slice that lays it out; the others keep the readable column until then.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isWide, wideSections } from "../../src/ui/shell/wide.ts";

test("«Обзор», the three sub-pages of «Cash Flow» and «Счета» take the whole width; a section not laid out for it keeps the column", () => {
  assert.deepEqual([...wideSections], ["overview", "forecast", "budget", "cashflow", "invoices"]);
  assert.equal(isWide("overview"), true);
  assert.equal(isWide("cashflow"), true);
  assert.equal(isWide("invoices"), true);
  assert.equal(isWide("month"), false);
  assert.equal(isWide("taxHome"), false);
});
