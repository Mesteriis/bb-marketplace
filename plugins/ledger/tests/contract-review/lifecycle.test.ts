// «Как расторгнуть / Как продлить / Как изменить условия» (the owner's request of 07.12.2026): a required section of the
// assessment with three parts. Its quotes are checked by code as those of terms and risks; the reviewer gives verdicts on
// the parts (lifecycle-termination…); an assessment stored before has no section and says so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assessmentBody } from "../../src/core/contract-review/contract.ts";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { lifecycleItemIds } from "../../src/core/contract-review/lifecycle.ts";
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
  const protocol = await profile.call("contractReview.export", { contractId: "c1", assessmentId: view.assessment.id, format: "xlsx" });
  const files = readZip(Buffer.from(protocol.contentBase64, "base64"));
  assert.equal(files.has("xl/worksheets/sheet2.xml"), false);
  for (const value of ["Как расторгнуть", "Исполнитель тоже может расторгнуть"]) assert.equal(files.get("xl/worksheets/sheet1.xml")!.toString("utf8").includes(value), false, value);
});
