import assert from "node:assert/strict";
import { test } from "node:test";
import { archive, importedFixture, invoices } from "./imported-fixture.ts";

test("архив возвращает пять метаданных и все оригиналы через сессию владельца", async t => {
  const { call, db, dispose, revoke, seed } = await importedFixture();
  t.after(dispose);

  const first = { archive, year: 2026, number: 5 };
  await assert.rejects(call("billing.importedList", {}, ""), { code: "forbidden" });
  await assert.rejects(call("billing.importedFile", first, ""), { code: "forbidden" });
  assert.deepEqual(await call("billing.importedList", {}), []);
  await assert.rejects(call("billing.importedFile", first), { code: "not_found" });
  seed();
  assert.deepEqual(await call("billing.importedList", {}), invoices.map(({ metadata }) => metadata));
  for (const { metadata: { archive, year, number, sha256 }, pdf } of invoices) {
    const file = await call("billing.importedFile", { archive, year, number }) as { contentBase64: string; sha256: string };
    assert.deepEqual(Buffer.from(file.contentBase64, "base64"), pdf);
    assert.equal(file.sha256, sha256);
  }

  assert.deepEqual(await call("billing.historical", { contractId: "unconfigured", month: "2026-10" }), {
    archive, number: 5, servicesEurMinor: "646000", compensationEurMinor: "71500", totalEurMinor: "717500",
    sha256: invoices[0].metadata.sha256, contentBase64: invoices[0].pdf.toString("base64"),
  });

  await assert.rejects(call("billing.importedFile", { ...first, archive: "other-archive" }), { code: "forbidden" });
  await assert.rejects(call("billing.importedFile", { ...first, year: 2024 }), { code: "not_found" });
  await assert.rejects(call("billing.importedFile", { ...first, number: 0 }), { code: "invalid" });
  db.prepare("UPDATE imported_invoices SET pdf_hash=? WHERE archive=? AND year=2026 AND number=5").run("0".repeat(64), archive);
  await assert.rejects(call("billing.importedFile", first), { code: "conflict" });
  db.prepare("UPDATE imported_invoices SET pdf_hash=?, record_hash=? WHERE archive=? AND year=2026 AND number=5")
    .run(invoices[0].metadata.sha256, "0".repeat(64), archive);
  await assert.rejects(call("billing.importedFile", first), { code: "conflict" });

  assert.equal((await revoke()).status, 204);
  await assert.rejects(call("billing.importedList", {}), { code: "forbidden" });
  await assert.rejects(call("billing.importedFile", first), { code: "forbidden" });
});
