// Review 4 of L1: a bare page number between the groups of an IBAN is skipped only at a PDF page's boundary, which the
// reader tells the runner (`pageStarts`); the runner passes it to the masking when the text keeps the reader's lines.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createReviewRunner, type RunnerDeps } from "../../src/adapters/bb/contract-review/runner.ts";
import { openContractReviewStore } from "../../src/adapters/bb/contract-review/store.ts";
import { fileLines } from "../../src/adapters/bb/contract-review/text-source.ts";
import { layoutPdf } from "../../src/adapters/bb/billing/layout-pdf.ts";

const sha = "1".repeat(64);
const body = ["CONTRATO DE SERVICIOS", "1. Objeto", "1.1 El profesional presta servicios de desarrollo de software.", "2. Pago",
  "2.1 El pago se hará por transferencia a la cuenta del profesional indicada abajo.", "Cuenta ES91 2100"];

async function stored(pageStarts: number[] | undefined) {
  const db = new DatabaseSync(":memory:");
  const store = openContractReviewStore(db as never);
  store.saveSettings({ ...store.settings(), maskNumbers: true });
  const deps: RunnerDeps = {
    db: db as never, store,
    latestFile: () => ({ id: "f1", name: "a.pdf", sha256: sha }),
    readFile: () => new Uint8Array(),
    extract: async () => ({ kind: "lines", lines: [...body, "2", "0418 4502 0005 1332, a nombre del profesional."], pageStarts }),
    profile: () => ({ ownerRole: "provider", counterpartyKind: "company" }),
    agentProject: async () => "proj",
    probe: async () => ({ ok: false, reason: "нет" }),
    spawn: () => new Promise(() => undefined),
    stop: async () => undefined,
    delay: () => new Promise(() => undefined),
    now: () => new Date("2026-12-06T10:00:00Z"),
  };
  const runner = createReviewRunner(deps);
  runner.enqueue("c1", "upload");
  for (let i = 0; i < 5; i++) { await runner.settled(); await new Promise(resolve => setImmediate(resolve)); }
  return store.text(sha)!.masked;
}

test("проверка 4: голый номер страницы на границе страницы PDF пропускается в IBAN; без сведений о странице — нет", async () => {
  // Line 6 «2» is the last line of page 1, line 7 starts page 2.
  assert.match(await stored([7]), /Cuenta \[IBAN-1\], a nombre/u);
  assert.doesNotMatch(await stored(undefined), /\[IBAN-1\]/u);
});

test("проверка 4: разбор PDF называет строки, с которых начинаются страницы", async () => {
  const lines = Array.from({ length: 90 }, (_, i) => `Cláusula ${i + 1}. Texto de prueba de la cláusula número ${i + 1}.`);
  const pdf = layoutPdf({ language: "es", footer: "{page}", blocks: lines.map(text => ({ kind: "section", title: text, rows: [] })) as never });
  const read = await fileLines(pdf);
  assert.equal(read.kind, "lines");
  if (read.kind !== "lines") return;
  assert.ok(read.pageStarts && read.pageStarts.length >= 1, JSON.stringify(read.pageStarts));
  // The line before a page's start is that page's footer: its number.
  assert.equal(read.lines[read.pageStarts[0] - 1], "1");
});
