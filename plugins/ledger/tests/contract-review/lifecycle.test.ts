// «Как расторгнуть / Как продлить / Как изменить условия» (the owner's request of 07.12.2026): a required section of the
// assessment with three parts. Its quotes are checked by code as those of terms and risks; the reviewer gives verdicts on
// the parts (lifecycle-termination…); an assessment stored before has no section and says so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assessmentBody } from "../../src/core/contract-review/contract.ts";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { lifecycleItemIds } from "../../src/core/contract-review/lifecycle.ts";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { memoXlsx } from "../../src/adapters/bb/contract-review/export.ts";
import { lifecycleCards } from "../../src/core/contract-review/lifecycle-view.ts";
import { assessorTask, reviewerTask } from "../../src/core/contract-review/prompts.ts";
import { honestAssessment, honestLifecycle, servicesText } from "./fixtures.ts";

const requestId = "00000000-0000-4000-8000-000000000001";
const context = { ownerRole: "provider", counterpartyKind: "company", country: "ES", status: "autonomo", language: "ru" } as const;

test("раздел lifecycle обязателен: без него вызов отклоняется с понятной агенту ошибкой", () => {
  const { lifecycle: _lifecycle, ...without } = honestAssessment(requestId);
  const read = readAssessmentArguments(without);
  assert.equal(read.ok, false);
  assert.match(read.ok ? "" : read.error, /lifecycle: обязательное поле — объект/u);
  const partial = readAssessmentArguments({ ...honestAssessment(requestId), lifecycle: { termination: honestLifecycle().termination } });
  assert.match(partial.ok ? "" : partial.error, /lifecycle\.renewal: обязательное поле — объект/u);
  // Sent as a JSON string (a usual distortion), it is read as the object.
  assert.equal(readAssessmentArguments({ ...honestAssessment(requestId), lifecycle: JSON.stringify(honestLifecycle()) }).ok, true);
});

test("цитаты раздела сверяются кодом: верная остаётся, ненайденная и из чужого пункта отклоняются с указанием части", () => {
  const input = honestAssessment(requestId);
  input.lifecycle.termination.clauses.push({ clause: "6.1", quote: "The Client may terminate this Agreement with 30 days written notice." },
    { clause: "2.2", quote: "The Contractor may terminate with 90 days notice." });
  const read = readAssessmentArguments(input);
  assert.equal(read.ok, true);
  const { assessment, rejected } = screenAssessment(read.ok ? read.value : (null as never), servicesText);
  assert.deepEqual(assessment.lifecycle!.termination.clauses, [{ clause: "6.1", quote: "The Client may terminate this Agreement at any time without notice." }]);
  assert.deepEqual(rejected, [{ kind: "termination", index: 1, reason: "цитата не найдена" }, { kind: "termination", index: 2, reason: "цитата не из этого пункта" }]);
  assert.deepEqual([assessment.lifecycle!.termination.status, assessment.lifecycle!.renewal.status, assessment.lifecycle!.amendment.status],
    ["described", "absent", "absent"]);
  assert.equal(assessment.lifecycle!.termination.unquoted, undefined);
});

test("часть «описано», у которой не осталось ни одной подтверждённой цитаты, помечается — не выдаётся за подтверждённую", () => {
  const input = honestAssessment(requestId);
  input.lifecycle.termination.clauses = [{ clause: "6.1", quote: "The Client may terminate this Agreement by registered mail." }];
  const read = readAssessmentArguments(input);
  const { assessment } = screenAssessment(read.ok ? read.value : (null as never), servicesText);
  assert.deepEqual([assessment.lifecycle!.termination.status, assessment.lifecycle!.termination.clauses, assessment.lifecycle!.termination.unquoted],
    ["described", [], true]);
  // A part the contract is silent on needs no quote.
  assert.equal(assessment.lifecycle!.renewal.unquoted, undefined);
});

test("задание оценщику требует раздел, даже если договор молчит; проверяющий получает части с itemId lifecycle-*", () => {
  const task = assessorTask({ requestId, text: servicesText, hidden: false, context });
  assert.match(task, /lifecycle \{ termination, renewal, amendment \}/u);
  assert.match(task, /Раздел lifecycle обязателен, даже если договор молчит: тогда status absent и в gaps — что попросить/u);
  const read = readAssessmentArguments(honestAssessment(requestId));
  const { assessment } = screenAssessment(read.ok ? read.value : (null as never), servicesText);
  const review = reviewerTask({ requestId, text: servicesText, hidden: false, assessment });
  const items = (JSON.parse(review.trim().split("\n").at(-1)!) as { items: { itemId: string; kind: string }[] }).items;
  assert.deepEqual(items.filter(row => row.kind === "lifecycle").map(row => row.itemId), ["lifecycle-termination", "lifecycle-renewal", "lifecycle-amendment"]);
  assert.deepEqual(lifecycleItemIds, ["lifecycle-termination", "lifecycle-renewal", "lifecycle-amendment"]);
  assert.match(review, /и по каждой части lifecycle \(расторжение, продление, изменение условий\)/u);
});

test("оценка, сохранённая до раздела, читается: lifecycle отсутствует", () => {
  const read = readAssessmentArguments(honestAssessment(requestId));
  const { assessment } = screenAssessment(read.ok ? read.value : (null as never), servicesText);
  const { lifecycle: _lifecycle, ...old } = assessment;
  const parsed = assessmentBody.safeParse(old);
  assert.equal(parsed.success, true);
  assert.equal(parsed.data?.lifecycle, undefined);
});

test("сервер: вердикты проверяющего по частям lifecycle принимаются и показываются; чужие id — нет", { timeout: 60_000 }, async t => {
  const { reviewProfile } = await import("./fixture.ts");
  const { docxOf } = await import("./fixtures.ts");
  const profile = await reviewProfile(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  assert.match(profile.spawned[1].args.prompt, /"itemId":"lifecycle-termination"/u);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [
    { itemId: "lifecycle-termination", verdict: "inaccurate", note: "Исполнитель тоже может расторгнуть — за 90 дней, это сказано верно; не хватает формы." },
    { itemId: "lifecycle-renewal", verdict: "confirm", note: "Срока нет." },
    { itemId: "lifecycle-other", verdict: "confirm", note: "Чужой id." },
  ] }, profile.spawned[1].id);
  const view = await profile.call("contractReview.view", { contractId: "c1" });
  assert.deepEqual(view.assessment.verdicts.map((row: any) => [row.itemId, row.verdict]),
    [["lifecycle-termination", "inaccurate"], ["lifecycle-renewal", "confirm"]]);
  assert.equal(view.assessment.body.lifecycle.termination.notice.days, 90);
  assert.match(view.current.notes.join(" "), /Вердиктов не к пунктам оценки: 1/u);
  // The memo is its own file with the reviewer's verdict on the part; the protocol has neither the section nor the verdicts.
  const { readZip } = await import("../../src/adapters/bb/accounts/zip-reader.ts");
  const memo = await profile.call("contractReview.exportMemo", { contractId: "c1", assessmentId: view.assessment.id, format: "xlsx" });
  assert.equal(memo.name, `memo-c1-v${view.assessment.version}.xlsx`);
  const sheet = readZip(Buffer.from(memo.contentBase64, "base64")).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  for (const value of ["Как расторгнуть", "Пункт 6.1", "неточно — Исполнитель тоже может расторгнуть"]) assert.ok(sheet.includes(value), value);
  const pdfMemo = await profile.call("contractReview.exportMemo", { contractId: "c1", assessmentId: view.assessment.id, format: "pdf" });
  assert.equal(pdfMemo.contentType, "application/pdf");
  // The protocol through the RPC, PDF and XLSX: no line of the section, no verdict of the reviewer (review of lifecycle, point 2).
  const protocol = await profile.call("contractReview.export", { contractId: "c1", assessmentId: view.assessment.id, format: "xlsx" });
  const files = readZip(Buffer.from(protocol.contentBase64, "base64"));
  assert.equal(files.has("xl/worksheets/sheet2.xml"), false);
  const protocolSheet = files.get("xl/worksheets/sheet1.xml")!.toString("utf8");
  const { pdfLines } = await import("../../src/adapters/bb/payroll/pdf-text.ts");
  const protocolPdf = await profile.call("contractReview.export", { contractId: "c1", assessmentId: view.assessment.id, format: "pdf" });
  const protocolText = (await pdfLines(Buffer.from(protocolPdf.contentBase64, "base64"))).join(" ");
  // Positive control: the protocol is the protocol (its own proposal is there).
  assert.ok(protocolSheet.includes("Invoices are payable within 15 days of receipt."));
  assert.ok(protocolText.includes("Invoices are payable within 15"), protocolText);
  for (const value of ["Как расторгнуть", "Как продлить", "Как изменить условия", "Договор описывает", "Договор молчит", "Срок уведомления",
    "клиент — без уведомления; вы — за 90 дней", "Клиент может расторгнуть договор", "уведомив клиента за 90 дней", "The Client may terminate",
    "Нет оплаты работ, сделанных до расторжения", "Оплата всех часов до даты расторжения", "Без причины", "Клиент — в любой момент",
    "Договор не говорит о сроке и продлении", "Нет срока действия", "Указать срок и порядок продления", "Договор не говорит, как менять условия",
    "Нет порядка изменения ставки", "Изменения — только письменным соглашением", "Чего не хватает", "Основание", "Проверяющий",
    "Исполнитель тоже может расторгнуть", "Срока нет.", "Чужой id.", "неточно", "подтверждаю", "Для вас", "памятк", "Памятк", "юридическ"]) {
    assert.equal(protocolSheet.includes(value), false, `XLSX: ${value}`);
    assert.equal(protocolText.includes(value), false, `PDF: ${value}`);
  }
  // A table cell wraps a long line into pieces between the columns: short words of the section can not be split that way.
  for (const word of ["расторг", "продлен", "уведомлен", "Проверяющ", "вердикт", "terminate", "lifecycle"]) {
    assert.equal(protocolSheet.includes(word), false, `XLSX: ${word}`);
    assert.equal(protocolText.includes(word), false, `PDF: ${word}`);
  }
});

test("цитата раздела в тексте без нумерации: номер пункта помечен «не подтверждён», как у риска (проверка lifecycle, замечание 1)", () => {
  const plain = "This agreement says the Contractor may terminate with ninety days written notice and nothing else of note here.";
  const input = honestAssessment(requestId);
  input.terms = [];
  input.disagreements = [];
  input.risks = [{ ...input.risks[0], clause: "9.9", quote: "may terminate with ninety days written notice" }];
  input.lifecycle.termination.clauses = [{ clause: "9.9", quote: "may terminate with ninety days written notice" }];
  const read = readAssessmentArguments(input);
  const { assessment, rejected } = screenAssessment(read.ok ? read.value : (null as never), plain);
  assert.deepEqual(rejected, []);
  assert.equal(assessment.risks[0].clauseUnconfirmed, true);
  assert.deepEqual(assessment.lifecycle!.termination.clauses, [{ clause: "9.9", quote: "may terminate with ninety days written notice", clauseUnconfirmed: true }]);
  // Stored, read back and shown: the mark survives the schema, the card and the memo.
  const stored = assessmentBody.parse(assessment);
  assert.equal(stored.lifecycle!.termination.clauses[0].clauseUnconfirmed, true);
  assert.deepEqual(lifecycleCards(stored.lifecycle!)[0].clauses, [{ clause: "9.9", quote: "may terminate with ninety days written notice", clauseUnconfirmed: true }]);
  const memo = readZip(memoXlsx({ reference: "Д-c1", ownerName: "Учебное дело", counterpartyName: "Учебный клиент", date: "2026-12-06",
    ownerRole: "provider", counterpartyRole: "заказчик" }, { section: stored.lifecycle!, verdicts: {} })).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  assert.ok(memo.includes("Пункт 9.9 · номер не подтверждён"));
});
