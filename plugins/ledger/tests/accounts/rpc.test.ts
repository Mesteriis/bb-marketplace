import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";
import { bbvaWorkbook } from "./bbva-fixture.ts";
import { santanderRows, santanderWorkbook } from "./santander-fixture.ts";

const contract = { clientId: "client", contractId: "deal" };
const personal = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX", bankAddress: "Synthetic street 1" },
};
const credit = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "credit", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
  credit: { contractNumber: "0123456789", limitMinor: "30000000",
    topUp: { account: "30232810300000000001", purpose: "Пополнение по договору 0123456789" } },
};

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "A-1", importedArchive: "arch" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { ...contract, contour: "autonomo", currency: "EUR", accountId: "bbva-autonomo" });
  const db = bb.storage.database();
  return { call, db };
}

async function importStatement(call: (method: string, input?: object) => Promise<unknown>, input: object) {
  const preview = await call("accounts.previewImport", input) as { token: string; counts: object };
  const applied = await call("accounts.applyImport", { ...input, confirmation: preview.token }) as { counts: object };
  return { preview: preview.counts, applied: applied.counts };
}

test("счета: маска по умолчанию, полные реквизиты только через accounts.reveal", async t => {
  const { call, db } = await profile(t);
  const created = await call("accounts.create", personal) as { id: string; mask: string };
  assert.match(created.id, /^acct-[0-9a-f]{8}$/u);
  assert.equal(created.mask, "•• 1332");
  const list = JSON.stringify(await call("accounts.list"));
  const card = JSON.stringify(await call("accounts.get", { id: created.id }));
  for (const text of [list, card, JSON.stringify(db.prepare("SELECT view FROM ledger_owner_account_journal").all())]) {
    assert.equal(text.includes("ES9121000418450200051332"), false);
    assert.equal(text.includes("BBVAESMMXXX"), false);
  }
  assert.deepEqual(await call("accounts.reveal", { id: created.id }), {
    requisites: personal.requisites, credit: null,
    transferText: "Получатель: Synthetic Holder\nБанк: BBVA\nIBAN: ES9121000418450200051332\nBIC: BBVAESMMXXX\nАдрес банка: Synthetic street 1",
  });

  const { requisites: _, ...open } = personal;
  await call("accounts.update", { ...open, id: created.id, bank: "BBVA Sant Cugat", keepRequisites: true });
  assert.equal((await call("accounts.reveal", { id: created.id }) as { requisites: { iban: string } }).requisites.iban,
    "ES9121000418450200051332");
  await assert.rejects(call("accounts.update", { ...personal, id: created.id,
    requisites: { ...personal.requisites, iban: "ES9221000418450200051332" } }), { code: "invalid", message: "Неверный IBAN: контрольные разряды не сходятся." });
  assert.equal((await call("accounts.close", { id: created.id, closedOn: "2026-12-01" }) as { closedOn: string }).closedOn, "2026-12-01");

  const card2 = await call("accounts.create", credit) as { id: string; mask: string; credit: object };
  assert.deepEqual([card2.mask, card2.credit], ["•• 4321", { limitMinor: "30000000", contractMask: "•• 6789" }]);
  assert.equal((await call("accounts.reveal", { id: card2.id }) as { transferText: string }).transferText, [
    "Получатель: Синтетический Держатель", "Счёт: 30232810300000000001", "Банк: АО «Синтетический банк»", "БИК: 044525999",
    "Корр. счёт: 30101810600000000999", "ИНН банка: 7700000000", "КПП банка: 770001001",
    "Назначение платежа: Пополнение по договору 0123456789",
  ].join("\n"));
});

test("BBVA XLSX в личный счёт: три операции, повтор — 0 новых, остаток из выписки", async t => {
  const { call, db } = await profile(t);
  const { id } = await call("accounts.create", personal) as { id: string };
  const input = { id, format: "bbva-xlsx", content: Buffer.from(bbvaWorkbook()).toString("base64") };
  assert.deepEqual(await importStatement(call, input), {
    preview: { insert: 3, same: 0, conflict: 0 }, applied: { insert: 3, same: 0, conflict: 0 },
  });
  assert.deepEqual((await importStatement(call, input)).preview, { insert: 0, same: 3, conflict: 0 });
  const card = await call("accounts.get", { id }) as { balances: unknown; operations: { id: string }[] };
  assert.deepEqual(card.balances, [{ currency: "EUR", product: "", on: "2026-08-15", minor: "323140", debtMinor: null }]);
  assert.deepEqual(card.operations.map(row => row.id), [
    "bbva-69fb224610253e389a3324bfc37b0533", "bbva-c794036d60361208c458560c97f97573", "bbva-51de588d83f0660a1a8d69923b9fc8dc",
  ]);
  // A description stored with the full card number by the earlier script is the same operation.
  db.prepare("UPDATE ledger_bank_operations SET description=? WHERE id=?")
    .run("Pago con tarjeta · Café Síntesis · Tarjeta 4111111111111111", "bbva-51de588d83f0660a1a8d69923b9fc8dc");
  assert.deepEqual((await importStatement(call, input)).preview, { insert: 0, same: 3, conflict: 0 });
  // A currency the account does not hold is refused.
  const usd = { id, format: "csv", content: "id,date,amount,currency,description\nu1,2026-08-01,10.00,USD,Синтетика\n" };
  await assert.rejects(call("accounts.previewImport", usd), { code: "invalid" });
});

test("Santander XLSX: формат определяется сам, повтор — 0 новых, более длинная выписка добавляет только новые строки", async t => {
  const { call } = await profile(t);
  const { id } = await call("accounts.create", { ...personal, bank: "Santander", holder: "Synthetic Family Member",
    requisites: { ...personal.requisites, bic: "BSCHESMMXXX" } }) as { id: string };
  const input = { id, format: "xlsx", content: Buffer.from(santanderWorkbook()).toString("base64") };
  const preview = await call("accounts.previewImport", input) as { format: string; balances: unknown };
  assert.equal(preview.format, "santander-xlsx");
  assert.deepEqual(preview.balances, [{ currency: "EUR", product: "", on: "2026-12-05", minor: "81294" }]);
  assert.deepEqual(await importStatement(call, input), {
    preview: { insert: 5, same: 0, conflict: 0 }, applied: { insert: 5, same: 0, conflict: 0 },
  });
  assert.deepEqual((await importStatement(call, input)).preview, { insert: 0, same: 5, conflict: 0 });
  const longer = santanderWorkbook({ rows: [
    ["05/12/2026", "05/12/2026", "TRANSACCION CONTACTLESS EN QUIOSCO SINTETICO", "−2,94", "810,00", "EUR"],
    ...santanderRows,
    ["30/11/2026", "30/11/2026", "TRANSFERENCIA INMEDIATA DE OTRA PERSONA", "500,00", "2.000,00", "EUR"],
  ], balance: "810,00 EUR" });
  assert.deepEqual(await importStatement(call, { ...input, format: "santander-xlsx", content: Buffer.from(longer).toString("base64") }), {
    preview: { insert: 2, same: 5, conflict: 0 }, applied: { insert: 2, same: 5, conflict: 0 },
  });
  const card = await call("accounts.get", { id }) as { balances: unknown; operations: { minor: string }[] };
  assert.deepEqual(card.balances, [{ currency: "EUR", product: "", on: "2026-12-05", minor: "81000", debtMinor: null }]);
  assert.equal(card.operations.length, 7);
  // BBVA chosen for a Santander file, or a file of another account, is refused; the IBAN is never printed whole.
  await assert.rejects(call("accounts.previewImport", { ...input, format: "bbva-xlsx" }),
    { code: "invalid", message: "Это выписка Santander, а выбран формат BBVA XLSX." });
  const other = await call("accounts.create", { ...personal, bank: "Santander",
    requisites: { ...personal.requisites, iban: "ES7921000813610123456789" } }) as { id: string };
  await assert.rejects(call("accounts.previewImport", { ...input, id: other.id }),
    { code: "invalid", message: "Выписка от другого счёта: IBAN в файле оканчивается на 1332, у счёта — на 6789." });
});

test("BBVA XLSX при автоопределении читается как BBVA", async t => {
  const { call } = await profile(t);
  const { id } = await call("accounts.create", personal) as { id: string };
  const preview = await call("accounts.previewImport", { id, format: "xlsx", content: Buffer.from(bbvaWorkbook()).toString("base64") }) as
    { format: string; counts: object };
  assert.deepEqual([preview.format, preview.counts], ["bbva-xlsx", { insert: 3, same: 0, conflict: 0 }]);
});

test("счёт клиента оплачен на личный счёт: сопоставлен, «Обзор» показывает оплату", async t => {
  const { call, db } = await profile(t);
  // The archived invoice carries real digests of its record and PDF, as the backup checks them.
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(Buffer.from([0])).digest("hex");
  db.prepare("INSERT INTO imported_invoices VALUES ('arch',2026,1,'2026-10','EUR','717500',X'00',?,X'00',?)").run(digest, digest);
  const { id } = await call("accounts.create", personal) as { id: string };
  await importStatement(call, { id, format: "csv",
    content: "id,date,amount,currency,description\np1,2026-11-10,7175.00,EUR,Оплата счёта № 1\n" });
  assert.deepEqual((await call("bank.unmatched", { ...contract, account: id }) as { id: string }[]).map(row => row.id), ["p1"]);
  const input = { ...contract, operation: { account: id, id: "p1" }, invoice: { archive: "arch", year: 2026, number: 1 }, feeMinor: "0" };
  const proposal = await call("bank.propose", input) as { token: string; balance: { remainingMinor: string } };
  assert.equal(proposal.balance.remainingMinor, "0");
  await call("bank.confirm", { ...input, confirmation: proposal.token, reason: null });
  assert.deepEqual(db.prepare("SELECT account FROM ledger_bank_payments WHERE id='p1'").all(), [{ account: id }]);
  assert.deepEqual(await call("bank.balance", { ...contract, archive: "arch", year: 2026, number: 1 }), {
    currency: "EUR", totalMinor: "717500", paidMinor: "717500", netMinor: "717500", feeMinor: "0", remainingMinor: "0",
  });
  const overview = await call("workspace.overview", { ...contract, month: "2026-11" }) as { months: { id: string; receivedMinor: string }[] };
  assert.deepEqual(overview.months.at(-1), { id: "2026-11", receivedMinor: "717500", spentMinor: "0" });
  // A personal account is never part of the legacy pool.
  assert.equal((await call("workspace.reporting") as { accounts: string[] }).accounts.includes(id), false);
  // The payment is in the history and the profile still backs up: the receipt checks accept an owner's account.
  // The invoice number reads whole, as on the invoice.
  assert.deepEqual((await call("workspace.activity") as { title: string; detail: string }[])
    .filter(row => row.title === "Подтверждена банковская сверка").map(row => row.detail), ["Счёт № 1 · дата операции 2026-11-10"]);
  const { capture } = await import("../../src/adapters/bb/backup/snapshot.ts");
  const wrapped = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  assert.ok(capture(wrapped, "2026-12-03T10:00:00.000Z", 10_000_000).length > 0);
});

test("перевод между своими счетами: предложен, подтверждён, не ждёт сверки; обмен валют не предлагается", async t => {
  const { call, db } = await profile(t);
  const { id } = await call("accounts.create", { ...personal, currencies: ["EUR", "USD"] }) as { id: string };
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('bbva-autonomo','to-personal','2026-11-03','-50000','EUR','Перевод себе'),
    ('bbva-autonomo','from-personal','2026-11-20','30000','EUR','Пополнение')`);
  await importStatement(call, { id, format: "csv", content: ["id,date,amount,currency,description",
    "in,2026-11-04,500.00,EUR,Перевод от себя", "out,2026-11-20,-300.00,EUR,Перевод себе",
    "fx-out,2026-11-21,-100.00,EUR,Обмен", "fx-in,2026-11-21,108.00,USD,Обмен"].join("\n") + "\n" });
  const suggestedType = { suggested: [] as { from: { id: string }; to: { id: string } }[] };
  const { suggested } = await call("accounts.transfers") as typeof suggestedType;
  assert.deepEqual(suggested.map(row => [row.from.id, row.to.id]), [["to-personal", "in"], ["out", "from-personal"]]);
  assert.deepEqual((await call("bank.unmatched", { ...contract, account: "bbva-autonomo" }) as { id: string }[]).map(row => row.id).sort(),
    ["from-personal", "to-personal"]);
  await call("accounts.confirmTransfer", { from: suggested[1].from, to: suggested[1].to });
  await call("accounts.rejectTransfer", { from: suggested[0].from, to: suggested[0].to });
  assert.deepEqual((await call("bank.unmatched", { ...contract, account: "bbva-autonomo" }) as { id: string }[]).map(row => row.id),
    ["to-personal"]);
  assert.deepEqual((await call("accounts.transfers") as { suggested: unknown[] }).suggested, []);
  // A rejected pair leaves only itself out: «to-personal» stays free for another credit.
  db.exec("INSERT INTO ledger_bank_operations VALUES ('" + id + "','in-again','2026-11-05','50000','EUR','Перевод от себя')");
  assert.deepEqual((await call("accounts.transfers") as typeof suggestedType).suggested.map(row => [row.from.id, row.to.id]),
    [["to-personal", "in-again"]]);
  // An exchange is linked by hand only.
  const fx = { from: { account: id, id: "fx-out" }, to: { account: id, id: "fx-in" } };
  await assert.rejects(call("accounts.confirmTransfer", fx), { code: "conflict" });
  // A currency exchange within one account is linked by hand; two debits are not a transfer.
  await assert.rejects(call("accounts.linkTransfer", { from: fx.from, to: { account: "bbva-autonomo", id: "to-personal" } }),
    { code: "invalid" });
  const linked = await call("accounts.linkTransfer", fx) as { state: string; manual: boolean };
  assert.deepEqual([linked.state, linked.manual], ["confirmed", true]);
  assert.deepEqual(await call("accounts.linkTransfer", fx), linked);
  // A pair the owner once rejected can still be linked by hand: the link replaces the rejection.
  const relinked = await call("accounts.linkTransfer", { from: suggested[0].from, to: suggested[0].to }) as { state: string; manual: boolean };
  assert.deepEqual([relinked.state, relinked.manual], ["confirmed", true]);
  assert.deepEqual((await call("accounts.transfers") as { decided: { from: { id: string }; state: string }[] }).decided
    .filter(row => row.from.id === "to-personal").map(row => row.state), ["confirmed"]);
});

test("справка Т-Банка PDF в личный рублёвый счёт: операции из разбора сверки зарплаты, повтор — 0 новых", async t => {
  const { statementPdf } = await import("../payroll/statement-fixture.ts");
  const { call } = await profile(t);
  const { credit: _, ...current } = credit;
  // The synthetic statement's account number; BIC 044525001 makes its check digit valid.
  const { id } = await call("accounts.create", { ...current, kind: "current",
    requisites: { ...credit.requisites, account: "40817810000000000000", bik: "044525001" } }) as { id: string };
  const input = { id, format: "tbank-pdf", content: Buffer.from(statementPdf()).toString("base64") };
  assert.deepEqual((await importStatement(call, input)).applied, { insert: 5, same: 0, conflict: 0 });
  assert.deepEqual((await importStatement(call, input)).preview, { insert: 0, same: 5, conflict: 0 });
});

test("справка кредитной карты Т-Банка: импорт в счёт кредитки, долг по лимиту, погашение с текущего счёта — пара", async t => {
  const { creditPdf } = await import("./tbank-credit-fixture.ts");
  const { call, db } = await profile(t);
  const { id } = await call("accounts.create", { ...credit, limitMinor: undefined,
    requisites: { ...credit.requisites, account: "47427810400000005678" },
    credit: { ...credit.credit, limitMinor: "50000000" } }) as { id: string };
  const wrong = { id, format: "tbank-pdf", content: Buffer.from(creditPdf({ account: "47427810000000000000", contract: "9999999999" })).toString("base64") };
  await assert.rejects(call("accounts.previewImport", wrong), { code: "conflict",
    message: "Справка относится к другому счёту: в справке счёт •• 0000 и договор •• 9999, в карточке — счёт •• 5678 и договор •• 6789." });
  const input = { id, format: "tbank-pdf", content: Buffer.from(creditPdf()).toString("base64") };
  assert.deepEqual(await importStatement(call, input), {
    preview: { insert: 4, same: 0, conflict: 0 }, applied: { insert: 4, same: 0, conflict: 0 },
  });
  assert.deepEqual((await importStatement(call, input)).preview, { insert: 0, same: 4, conflict: 0 });
  const card = await call("accounts.get", { id }) as { balances: unknown };
  assert.deepEqual(card.balances, [{ currency: "RUB", product: "", on: "2026-12-03", minor: "-15708579", debtMinor: "15708579" }]);
  // Paying the card off from a current account is a transfer pair.
  const { credit: _, ...plain } = credit;
  const current = await call("accounts.create", { ...plain, kind: "current" }) as { id: string };
  db.prepare("INSERT INTO ledger_bank_operations VALUES (?, 'payoff', '2026-11-19', '-5000000', 'RUB', 'Погашение кредитки')").run(current.id);
  const { suggested } = await call("accounts.transfers") as { suggested: { from: { account: string; id: string }; to: { account: string; id: string } }[] };
  assert.deepEqual(suggested.map(row => [row.from, row.to]), [[{ account: current.id, id: "payoff" },
    { account: id, id: "tbank:2026-11-20T14:05/2026-11-20T14:05/5000000/1234" }]]);
});

test("квартальный пакет: оплата счёта клиента на личный счёт попадает в сверенные платежи", async t => {
  const { quarterSnapshot } = await import("../../src/adapters/bb/export/sources.ts");
  const { call, db } = await profile(t);
  db.exec("INSERT INTO imported_invoices VALUES ('arch',2026,1,'2026-10','EUR','717500',X'00','x',X'00','y')");
  const { id } = await call("accounts.create", personal) as { id: string };
  await importStatement(call, { id, format: "csv", content: "id,date,amount,currency,description\np1,2026-11-10,7175.00,EUR,Оплата счёта № 1\n" });
  const input = { ...contract, operation: { account: id, id: "p1" }, invoice: { archive: "arch", year: 2026, number: 1 }, feeMinor: "0" };
  const proposal = await call("bank.propose", input) as { token: string };
  await call("bank.confirm", { ...input, confirmation: proposal.token, reason: null });
  const wrapped = { exec: (sql: string) => db.exec(sql), prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const sources = {
    expenses: { list: () => [], readOriginals: () => [] },
    taxArchive: { list: () => ({ items: [], next: null }), get: () => null, file: () => ({ contentBase64: "" }) },
    reconciliation: { unmatched: () => [] },
    billing: { readIssued: () => [], readExpected: () => [] },
  } as unknown as Parameters<typeof quarterSnapshot>[1];
  const snapshot = quarterSnapshot(wrapped, sources, { id: "owner", role: "owner" },
    { projectId: "project", taxpayerId: "biz", year: 2026, quarter: 4, id: "q", accounts: ["bbva-autonomo"], questions: [], expenseTax: [] }, []);
  assert.deepEqual(snapshot.confirmed.map(row => [row.account, row.id, row.net_minor, row.archive, row.number]),
    [[id, "p1", "717500", "arch", 1]]);
});

test("повтор создания счёта с тем же номером — конфликт; повтор решения по переводу возвращает прежний результат", async t => {
  const { call, db } = await profile(t);
  const first = await call("accounts.create", personal) as { id: string };
  await assert.rejects(call("accounts.create", personal), { code: "conflict", message: "Счёт с этим номером уже есть: BBVA •• 1332." });
  assert.deepEqual((await call("accounts.list") as { accounts: { id: string }[] }).accounts.map(row => row.id).sort(),
    ["bbva-autonomo", first.id].sort());
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('bbva-autonomo','out','2026-11-03','-50000','EUR','Перевод себе'),
    ('${first.id}','in','2026-11-04','50000','EUR','Перевод от себя'),
    ('bbva-autonomo','out2','2026-11-10','-7000','EUR','Перевод себе'),
    ('${first.id}','in2','2026-11-10','7000','EUR','Перевод от себя')`);
  const pair = { from: { account: "bbva-autonomo", id: "out" }, to: { account: first.id, id: "in" } };
  const confirmed = await call("accounts.confirmTransfer", pair);
  assert.deepEqual(await call("accounts.confirmTransfer", pair), confirmed);
  const other = { from: { account: "bbva-autonomo", id: "out2" }, to: { account: first.id, id: "in2" } };
  const rejected = await call("accounts.rejectTransfer", other);
  assert.deepEqual(await call("accounts.rejectTransfer", other), rejected);
});

test("закрытый счёт: выписка с операциями позже закрытия отклоняется", async t => {
  const { call } = await profile(t);
  const { id } = await call("accounts.create", personal) as { id: string };
  await call("accounts.close", { id, closedOn: "2026-12-01" });
  const late = { id, format: "csv", content: "id,date,amount,currency,description\nlate,2026-12-05,10.00,EUR,После закрытия\n" };
  await assert.rejects(call("accounts.previewImport", late),
    { code: "conflict", message: "Счёт закрыт 01.12.2026: в выписке есть операции позже закрытия." });
  const early = { id, format: "csv", content: "id,date,amount,currency,description\nearly,2026-11-30,10.00,EUR,До закрытия\n" };
  assert.deepEqual((await importStatement(call, early)).applied, { insert: 1, same: 0, conflict: 0 });
});
