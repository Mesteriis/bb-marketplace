// K3d-3 review, mutants N02 and N03 (`pending.ts`): the declaration counted as filed lives only inside the call given to
// `asIfFiled` / `whileFiling` (AsyncLocalStorage.run). Through `enterWith` it would stay in the caller's context after
// the call — the rest of the RPC (a refusal after a failed step, a later read) would count a declaration that is not in
// the archive. Synthetic declaration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asIfFiled, pendingDeclaration, pendingDocument, whileFiling } from "../../src/adapters/bb/tax-archive/pending.ts";

const declaration = { id: "d-130", model: "130", year: 2026, quarter: 2 } as Parameters<typeof whileFiling>[0];

test("asIfFiled: внутри расчёта декларация считается поданной, после него в том же вызове — нет (N02)", async () => {
  const inside = await asIfFiled({ declaration, documentId: "doc-1" }, async () => [pendingDeclaration()?.id, pendingDocument("d-130")]);
  assert.deepEqual([inside, pendingDeclaration(), pendingDocument("d-130")], [["d-130", "doc-1"], null, null]);
});

test("whileFiling: внутри записи декларация считается поданной, после неё и после её отказа — нет (N03)", async () => {
  assert.equal(whileFiling(declaration, () => pendingDeclaration()?.id), "d-130");
  assert.equal(pendingDeclaration(), null);
  assert.throws(() => whileFiling(declaration, () => { throw new Error("шаг упал"); }), /шаг упал/u);
  await Promise.resolve();
  assert.equal(pendingDeclaration(), null);
});
