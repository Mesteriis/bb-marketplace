// Review of move 1 of the K3 tails, item 3: the quarter's sum of a 130 and its complementaria (60 + 20 = 80 €) holds only when
// the owner enters casilla 19 of each form (AEAT, model 130: 19 = 17 − 18, 18 — the earlier results), never casilla 17. The
// field of the filed result says so; 303 keeps its casilla 71.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filedResultField } from "../../src/ui/spain-tax/model.ts";

test("поле результата поданной декларации: 130 — casilla 19 с подсказкой про complementaria; 303 — casilla 71", () => {
  assert.deepEqual(filedResultField("130"), { label: "Результат, casilla 19",
    hint: "Минус — negativa. В complementaria — её casilla 19 (17 − 18: за вычетом прежних результатов), а не casilla 17." });
  assert.deepEqual(filedResultField("303"), { label: "Результат, casilla 71", hint: "Минус — a compensar или к возврату" });
});
