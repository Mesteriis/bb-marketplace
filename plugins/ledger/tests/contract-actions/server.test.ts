// Quick actions on the server, end to end on the fake host: the form's deadlines by code, the package queued once for the
// same inputs, the drafting agent and the reviewer in BB's personal project through their strict tools only, the package
// version with the reviewer's verdicts, the files (DOCX, PDF, ZIP), «Обзор» and the one push a week before the last day.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { docxLines } from "../../src/adapters/bb/contract-review/text-source.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { projectId, reviewProfile, until } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, servicesText } from "../contract-review/fixtures.ts";
import { honestPackage } from "./fixtures.ts";

const terminate = { kind: "terminate", date: "2027-03-31", ground: "without_cause", comment: "" } as const;

/** A contract assessed and reviewed: the ground the actions stand on. */
async function assessed(t: TestContext) {
  const profile = await reviewProfile(t);
  const pushes: { title: string; body: string }[] = [];
  profile.harness.inspection.sdk.stub("plugins.callRpc", ((args: any) => {
    if (args.pluginId !== "push-notifications") throw new Error(`unexpected ${args.pluginId}`);
    pushes.push(args.input);
    return { ok: true, channels: ["web"] };
  }) as never);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  const view = await profile.call("contractReview.view", { contractId: "c1" });
  /** The n-th thread (1-based) is bound to its action run. */
  const actionThread = (n: number) => until(() => profile.spawned.length >= n && profile.db.prepare(
    `SELECT 1 FROM ledger_contract_action_runs WHERE instr(body, ?) > 0`).get(`"threadId":"${profile.spawned[n - 1].id}"`) !== undefined, `тред ${n}`);
  const actionRequest = (thread: number) => profile.spawned[thread].args.pluginMetadata.contractAction.requestId as string;
  return { ...profile, assessmentId: view.assessment.id as string, pushes, actionThread, actionRequest };
}

test("комплект «Расторжение»: сроки кодом, один запуск на те же входы, составитель и проверяющий, вердикты, выгрузка", { timeout: 120_000 }, async t => {
  const profile = await assessed(t);
  const { assessmentId } = profile;
  // The form's deadlines: 90 calendar days (the kind not said) before 31.03.2027; today 06.12.2026.
  const preview = await profile.call("contractActions.preview", { contractId: "c1", assessmentId, form: terminate });
  assert.deepEqual(preview, { deadlines: { lastSendDay: "2026-12-31", earliestDate: "2027-03-06", compliant: true,
    notes: ["Вид дней в договоре не указан: срок посчитан в календарных днях."] }, grounds: [{ kind: "without_cause", label: "Без причины" }] });
  // A ground the contract does not give is refused.
  await assert.rejects(profile.call("contractActions.start", { contractId: "c1", assessmentId, form: { ...terminate, ground: "breach" } }),
    /Такого основания договор вам не даёт/u);

  const first = await profile.call("contractActions.start", { contractId: "c1", assessmentId, form: terminate });
  assert.equal(first.created, true);
  const again = await profile.call("contractActions.start", { contractId: "c1", assessmentId, form: terminate });
  assert.deepEqual([again.created, again.run.id], [false, first.run.id]);

  await profile.actionThread(3);
  const drafter = profile.spawned[2].args;
  assert.deepEqual([drafter.projectId, drafter.pluginMetadata.contractAction.role, drafter.model], [projectId, "drafter", "claude-fable-5-2"]);
  assert.match(drafter.prompt, /Действие: Расторгнуть договор; желаемая дата 31\.03\.2027; основание: Без причины\./u);
  assert.match(drafter.prompt, /Последний день отправки уведомления по расчёту Ledger: 31\.12\.2026/u);
  assert.match(drafter.prompt, /Ничего не отправляй и не подписывай/u);
  assert.equal((await profile.call("contractActions.view", { contractId: "c1" })).items[0].run.stateLabel, "Готовится");

  // Another thread, another project, a stranger's requestId: refused without a trace.
  const requestId = profile.actionRequest(2);
  assert.equal((await profile.tool("ledger_contract_package", honestPackage(requestId), "thread-x") as { isError?: boolean }).isError, true);
  assert.equal((await profile.tool("ledger_contract_package", honestPackage(requestId), profile.spawned[2].id, "other-project") as { isError?: boolean }).isError, true);
  const wrong = honestPackage(requestId);
  wrong.references.push({ clause: "6.1", quote: "The Contractor may terminate with 30 days notice." });
  const answer = await profile.tool("ledger_contract_package", wrong, profile.spawned[2].id);
  assert.equal(answer, "Комплект принят: ссылок 1, шагов 2, последствий 2. Отклонено ссылок 1: references[1] — цитата не найдена.");

  await profile.actionThread(4);
  const reviewer = profile.spawned[3].args;
  assert.deepEqual([reviewer.pluginMetadata.contractAction.role, reviewer.model], ["reviewer", "claude-opus-5-5"]);
  assert.match(reviewer.prompt, /ничего не обещано сверх договора/u);
  let view = await profile.call("contractActions.view", { contractId: "c1" });
  assert.equal(view.items.length, 1);
  assert.deepEqual([view.items[0].run.state, view.items[0].run.stateLabel, view.items[0].package.version], ["ready", "Готов", 1]);
  assert.deepEqual(view.items[0].package.body.references, [{ clause: "6.1", quote: "The Contractor may terminate with 90 days notice." }]);
  assert.deepEqual(view.items[0].package.body.checklist.map((row: any) => [row.id, row.until, row.late ?? false]), [["step-1", "2026-12-31", false], ["step-2", null, false]]);
  assert.deepEqual(view.items[0].package.invoiceDraft, { invoiceId: null,
    note: "Месяц 03.2027 ещё не закрыт: итоговый счёт за работы до даты расторжения сделайте в «Счетах» после закрытия месяца." });
  assert.deepEqual(view.items[0].run.notes, ["Ссылок на пункты отклонено проверкой цитат: 1."]);

  assert.equal(await profile.tool("ledger_contract_package_review", { requestId: profile.actionRequest(3), verdicts: [
    { itemId: "document", verdict: "confirm", note: "Ссылка на 6.1 верна, срок 90 дней соблюдён." },
    { itemId: "checklist", verdict: "inaccurate", note: "Добавьте адрес для уведомлений из договора." },
  ] }, profile.spawned[3].id), "Принято вердиктов 2.");
  view = await profile.call("contractActions.view", { contractId: "c1" });
  assert.deepEqual([view.items[0].run.state, view.items[0].run.stateLabel], ["reviewed", "Проверен"]);
  assert.deepEqual(view.items[0].package.verdicts.map((row: any) => [row.itemId, row.verdict]), [["document", "confirm"], ["checklist", "inaccurate"]]);

  // Files: the document to send (DOCX, PDF) and the whole package in a ZIP; nothing goes out.
  const packageId = view.items[0].package.id;
  const docx = await profile.call("contractActions.export", { contractId: "c1", packageId, format: "docx" });
  assert.equal(docx.name, "termination-c1-v1.docx");
  const lines = docxLines(readZip(Buffer.from(docx.contentBase64, "base64")).get("word/document.xml")!.toString("utf8"));
  assert.deepEqual(lines.slice(0, 2), ["Notice of Termination", "Dear Northwind Example Labs LLC,"]);
  assert.equal(lines.some(line => /Ledger|не юридическое/u.test(line)), false);
  const pdf = await profile.call("contractActions.export", { contractId: "c1", packageId, format: "pdf" });
  assert.equal(pdf.name, "termination-c1-v1.pdf");
  assert.equal((await pdfLines(Buffer.from(pdf.contentBase64, "base64")))[0], "Notice of Termination");
  const zip = await profile.call("contractActions.export", { contractId: "c1", packageId, format: "zip" });
  const files = readZip(Buffer.from(zip.contentBase64, "base64"));
  assert.deepEqual([...files.keys()].sort(), ["document-en.docx", "document-en.pdf", "package-ru.docx", "package-ru.pdf"]);
  const own = (await pdfLines(files.get("package-ru.pdf")!)).join("\n");
  for (const value of ["Комплект: расторгнуть договор", "Последний день отправки 31.12.2026", "Черновики для вас: Ledger ничего не отправляет и не подписывает",
    "ПЕРЕВОД НА РУССКИЙ", "Пункт 6.1", "1. Отправить уведомление клиенту", "до 31.12.2026", "Месяц 03.2027 ещё не закрыт",
    "Чек-лист неточно — Добавьте адрес для уведомлений из", "Последствия вердикта нет"]) assert.ok(own.includes(value), `${value}\n${own}`);
  const journal = profile.db.prepare("SELECT action FROM ledger_contract_action_journal ORDER BY sequence").all().map(row => row.action);
  assert.deepEqual(journal, ["contractAction.queue", "contractAction.start", "contractAction.package", "contractAction.verdicts", "contractAction.finish",
    "contractAction.export", "contractAction.export", "contractAction.export"]);
});

test("«Обзор» и push: срок комплекта виден; push один раз, когда до последнего дня ≤ 7 дней; повторов нет", { timeout: 120_000 }, async t => {
  const profile = await assessed(t);
  await profile.call("contractActions.start", { contractId: "c1", assessmentId: profile.assessmentId, form: terminate });
  await profile.actionThread(3);
  await profile.tool("ledger_contract_package", honestPackage(profile.actionRequest(2)), profile.spawned[2].id);
  await profile.actionThread(4);
  await profile.tool("ledger_contract_package_review", { requestId: profile.actionRequest(3), verdicts: [] }, profile.spawned[3].id);
  const pending = await profile.call("contractActions.pending");
  assert.deepEqual(pending.items.map((row: any) => [row.reference, row.label, row.lastSendDay, row.daysLeft, row.state]),
    [["Д-c1", "Расторгнуть договор", "2026-12-31", 25, "reviewed"]]);
  // 25 days ahead: no push yet.
  await profile.harness.behavior.runSchedule("contract-review");
  assert.equal(profile.pushes.length, 0);
  // 24.12.2026 — 7 days left: one push; the next ticks send nothing more.
  t.mock.timers.tick(18 * 86_400_000);
  await profile.relogin();
  await profile.harness.behavior.runSchedule("contract-review");
  await profile.harness.behavior.runSchedule("contract-review");
  assert.deepEqual(profile.pushes, [{ title: "Ledger: последний день отправки уведомления через 7 дн.",
    body: "Д-c1 · Расторгнуть договор: отправить не позже 31.12.2026. Ledger ничего не отправляет сам." }]);
  assert.equal(profile.db.prepare("SELECT count(*) AS n FROM ledger_contract_action_journal WHERE action='contractAction.push'").get()!.n, 1);
  assert.equal((await profile.call("contractActions.pending")).items[0].daysLeft, 7);
  // Past the last day the package leaves «Обзор».
  t.mock.timers.tick(8 * 86_400_000);
  await profile.relogin();
  assert.deepEqual((await profile.call("contractActions.pending")).items, []);
});
