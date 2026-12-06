// Review 1 of the second queue, finding 2: no rule of the second queue changes a year closed or a quarter filed with the
// earlier version — the figures of b38d3f11 (closed-b38d3f11.json, written by that revision on the same calls), new notes
// aside; the closed year names what today's rule would give instead.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { connect, restart } from "../review1/restart.ts";
import { closedFigures, closedScenario } from "./closed-scenario.ts";

const golden = JSON.parse(readFileSync(new URL("./closed-b38d3f11.json", import.meta.url), "utf8"));

test("закрытый 2026 и поданный III кв., закрытые прежней версией: цифры b38d3f11 побайтно (без текстов)", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const side = await closedScenario(t, { setup, connect, restart });
  assert.equal(golden.annual.resultMinor, "512925");
  assert.deepEqual(await closedFigures(side.call), golden);
  // Merged onto K1: the quarter whose declaration entered the archive waits for the owner's record of the filing.
  assert.deepEqual((await side.call("spainTax.quarter", { year: 2026, quarter: 3 })).unconfirmed, ["303"]);
  const annual = await side.call("irpf.annual", { year: 2026 });
  assert.ok(annual.notes.some((note: string) => /^По действующему правилу было бы /u.test(note)), JSON.stringify(annual.notes));
  // The reimbursement of 05.01.2027 already netted the expense in the closed 2026: the open 2027 does not count it again.
  const next = await side.call("irpf.deductions", { year: 2027 });
  assert.deepEqual(next.rows.filter((row: { id: string }) => row.id.startsWith("compensation:")), []);
});
