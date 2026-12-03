// The owner's Apple form: 53 charges of one payee over 2026, anonymised by the owner (amounts ×1,07, dates +1 day).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";

const rows: Charge[] = readFileSync(new URL("./fixtures/apple-shape.txt", import.meta.url), "utf8").trim().split("\n")
  .map((line, index) => {
    const [date, amount] = line.trim().split(/\s+/u);
    return { account: "acct-es", id: `apple-${index}`, date, minor: `-${Math.round(Number(amount.slice(1)) * 100)}`, currency: "EUR",
      description: "Apple.com/bill", region: "ES", sphere: "personal", category: null };
  });

test("форма Apple владельца: 4,27@14, 9,62@15, 36,37→41,72@24 (рост в сентябре) и прежняя 3,20@21 — «Подписка»", () => {
  assert.equal(rows.length, 53);
  const found = detect(rows, "2026-12-15");
  const sure = found.filter(row => row.confidence === "high");
  assert.deepEqual(sure.map(row => [row.expectedMinor, row.operations.length, row.priceRise, row.state]), [
    ["320", 9, false, "maybe_cancelled"],
    ["427", 9, false, "active"],
    ["962", 11, false, "active"],
    ["4172", 9, true, "active"],
  ]);
  const rise = sure.find(row => row.expectedMinor === "4172")!;
  assert.deepEqual(rise.priceHistory, [{ date: "2026-09-24", fromMinor: "3637", toMinor: "4172" }]);
});
