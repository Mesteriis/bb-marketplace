// «Юридическая оценка договора» through the plugin's server on the fake host: a signed file attached in the registry queues
// the assessment; the PDF/DOCX text is read, masked and given to a stubbed assessor (hidden thread, explicit provider and
// model); its answer is checked by code (quotes, clauses), a stubbed reviewer gives verdicts; the owner reads the values
// put back, the comparison with Ledger, decides on the protocol and exports it. Honest stops: no text, too long, model
// unavailable, a thread that ends without an answer; one run at a time, no second run over the same file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { docxOf, fixtureIdentifiers, honestAssessment, leaseText, pdfOf, scanPdf, servicesText } from "./fixtures.ts";
import { leaked, projectId, reviewProfile, taskOf, until } from "./fixture.ts";

const pdf = "application/pdf";
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A configured profile with the hiding of IBAN and e-mail ON (the owner's opt-in): the masking path is tested here. */
async function configured(t: Parameters<typeof reviewProfile>[0], options: Parameters<typeof reviewProfile>[1] = {}) {
  const profile = await reviewProfile(t, options);
  const { settings } = await profile.call("contractReview.settings");
  await profile.call("contractReview.saveSettings", { ...settings, projectId, maskNumbers: true });
  return profile;
}
const said = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const view = (profile: Awaited<ReturnType<typeof reviewProfile>>, contractId: string) => profile.call("contractReview.view", { contractId });

test("загрузка договора → оценщик → проверка цитат → проверяющий → готово; владелец видит значения, вердикты и расхождения", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1", { paymentTermDays: 30, irpfRetention: "15" });
  await profile.attach("c1-v1", pdfOf(servicesText), "services.pdf", pdf);
  await profile.thread(1);
  const assessor = profile.spawned[0].args;
  assert.equal(assessor.providerId, "claude-code");
  assert.equal(assessor.model, "claude-fable-5-2");
  assert.equal(assessor.visibility, "hidden");
  assert.deepEqual(assessor.executionInputSources, { providerId: "explicit", model: "explicit" });
  assert.equal(assessor.pluginMetadata.contractReview.role, "assessor");
  assert.equal(assessor.projectId, projectId);
  // What leaves Ledger: the masked text, no identifier, no name of the client or the contract.
  // The parsed task (the PDF wraps line 2.2 inside the IBAN — review 1): no identifier, no window of 7 of its digits.
  const task = taskOf(assessor.prompt);
  assert.deepEqual(leaked(task.contractText, fixtureIdentifiers), []);
  assert.deepEqual(leaked(assessor.prompt, fixtureIdentifiers), []);
  for (const value of ["Д-c1", "Учебный клиент c1", "Учебное дело"]) assert.equal(assessor.prompt.includes(value), false, value);
  assert.match(task.contractText, /Email: \[EMAIL-1\]/u);
  // NIE, names and phones reach the model as written (review 3).
  assert.match(task.contractText, /NIE X1234567L/u);
  assert.match(task.contractText, /IBAN \[IBAN-1\]/u);
  assert.match(assessor.title, /^Ledger · оценка договора · оценщик · 06\.12\.2026$/u);
  assert.equal((await view(profile, "c1")).current.status, "assessing");

  const answer = honestAssessment(profile.requestOf(0));
  answer.risks.push({ severity: "low", clause: "2.1", quote: "The Client may pay late without interest", why: "x", ask: "y" });
  const accepted = await profile.tool("ledger_contract_assessment", answer, profile.spawned[0].id);
  assert.match(said(accepted), /Принято: условий 3, рисков 3, пунктов протокола 2\. Отклонено 1: risks\[3\] — цитата не найдена\./u);
  await profile.thread(2);
  const reviewer = profile.spawned[1].args;
  assert.equal(reviewer.model, "claude-opus-5-5");
  assert.equal(reviewer.pluginMetadata.contractReview.role, "reviewer");
  assert.deepEqual(leaked(taskOf(reviewer.prompt).contractText, fixtureIdentifiers), []);
  // A second answer of the assessor is no longer taken.
  assert.match(said(await profile.tool("ledger_contract_assessment", answer, profile.spawned[0].id)), /недоступен/u);
  assert.equal((await view(profile, "c1")).current.status, "reviewing");

  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [
    { itemId: "risk-1", verdict: "confirm", note: "Да, пункт 3.1 забирает прежние наработки." },
    { itemId: "risk-3", verdict: "disagree", note: "Три года для фрилансера не всегда исполнимы в Испании — но риск есть." },
    { itemId: "item-1", verdict: "inaccurate", note: "Лучше 30 дней, 15 контрагент не примет." },
    { itemId: "risk-99", verdict: "confirm", note: "Чужой id." },
  ] }, profile.spawned[1].id);
  const ready = await view(profile, "c1");
  assert.equal(ready.current.status, "done");
  assert.deepEqual(ready.current.rejected, [{ kind: "risks", index: 3, reason: "цитата не найдена" }]);
  assert.match(ready.current.notes.join(" "), /Вердиктов не к пунктам оценки: 1/u);
  const assessment = ready.assessment;
  assert.equal(assessment.version, 1);
  assert.equal(assessment.seen, false);
  // Values put back for the owner, only on the server.
  assert.equal(assessment.body.parties.items[1].label, "Juan Ejemplo Ficticio (contractor@example.com)");
  assert.deepEqual(assessment.verdicts.map((row: any) => [row.itemId, row.verdict]), [["risk-1", "confirm"], ["risk-3", "disagree"], ["item-1", "inaccurate"]]);
  assert.equal(assessment.protocol[0].verdict.verdict, "inaccurate");
  assert.equal(assessment.body.norms[0].mark, "по памяти — сверить");
  assert.deepEqual(assessment.discrepancies.map((row: any) => [row.topic, row.contract, row.ledger]),
    [["payment", "60 дн.", "30 дн."], ["irpf", "удержание не упомянуто", "15 %"]]);
  assert.deepEqual(ready.actions, { assess: false, again: true, retry: false });
  // «Обзор»: a ready assessment not opened yet; opened, it is gone.
  assert.deepEqual((await profile.call("contractReview.pending")).items.map((row: any) => [row.contractId, row.reference]), [["c1", "Д-c1"]]);
  assert.deepEqual(await profile.call("contractReview.markSeen", { contractId: "c1", assessmentId: assessment.id }), { changed: true });
  assert.deepEqual(await profile.call("contractReview.markSeen", { contractId: "c1", assessmentId: assessment.id }), { changed: false });
  assert.deepEqual((await profile.call("contractReview.pending")).items, []);
  // The journal holds no contract text and no identifier.
  const journal = JSON.stringify(profile.db.prepare("SELECT action, detail FROM ledger_contract_review_journal").all());
  for (const value of [...fixtureIdentifiers, "Invoices are payable", "Northwind"]) assert.equal(journal.includes(value), false, value);
});

test("повтор по тому же файлу не создаёт запуска; «заново» — новая версия, прежняя сохраняется", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  const bytes = docxOf(servicesText);
  await profile.attach("c1-v1", bytes, "services.docx", docx);
  await profile.thread(1);
  // The same bytes again (another file record): the run already there.
  await profile.attach("c1-v1", bytes, "services-copy.docx", docx);
  const again = await profile.call("contractReview.start", { contractId: "c1", again: false });
  assert.equal(again.created, false);
  assert.equal(profile.db.prepare("SELECT count(*) AS n FROM ledger_contract_review_runs").get()?.n, 1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  assert.equal((await profile.call("contractReview.start", { contractId: "c1", again: false })).created, false);
  const fresh = await profile.call("contractReview.start", { contractId: "c1", again: true });
  assert.equal(fresh.created, true);
  await profile.thread(3);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(2)), profile.spawned[2].id);
  await profile.thread(4);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(3), verdicts: [] }, profile.spawned[3].id);
  const shown = await view(profile, "c1");
  assert.deepEqual(shown.versions.map((row: any) => row.version), [2, 1]);
  assert.equal(shown.assessment.version, 2);
  const first = await profile.call("contractReview.version", { contractId: "c1", assessmentId: shown.versions[1].id });
  assert.equal(first.version, 1);
});

test("скан без текста — «нет текста», длинный договор — «не поместился», без запуска агента", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("scan");
  await profile.attach("scan-v1", scanPdf(), "scan.pdf", pdf);
  await until(async () => (await view(profile, "scan")).current?.status === "no_text", "нет текста");
  assert.match((await view(profile, "scan")).current.notes[0], /В файле нет текста: загрузите распознанную копию/u);
  await profile.contract("long");
  await profile.attach("long-v1", docxOf(`${servicesText}\n${"Clause text. ".repeat(10_000)}`), "long.docx", docx);
  await until(async () => (await view(profile, "long")).current?.status === "too_long", "не поместился");
  assert.match((await view(profile, "long")).current.notes[0], /не поместился: \d+ знаков при пределе 120000/u);
  await profile.contract("odd");
  await profile.attach("odd-v1", Buffer.from("plain text, not a contract file"), "odd.txt", "text/plain");
  await until(async () => (await view(profile, "odd")).current?.status === "unsupported", "не PDF и не DOCX");
  assert.equal(profile.spawned.length, 0);
  // «Повторить» after an honest stop over the same file is allowed (the owner may have changed nothing — it says the same).
  assert.deepEqual((await view(profile, "scan")).actions, { assess: false, again: false, retry: true });
});

test("модель недоступна — статус без пустой оценки; после исправления «Повторить» запускает", { timeout: 60_000 }, async t => {
  const profile = await configured(t, { models: ["claude-sonnet-5-5"] });
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(leaseText), "lease.docx", docx);
  await until(async () => (await view(profile, "c1")).current?.status === "model_unavailable", "модель недоступна");
  assert.match((await view(profile, "c1")).current.notes[0], /Модель оценки claude-fable-5-2 \(claude-code\) недоступна: провайдер её не предлагает/u);
  assert.equal((await view(profile, "c1")).assessment, null);
  profile.setModels(null);
  assert.equal((await profile.call("contractReview.retry", { contractId: "c1" })).created, true);
  await until(async () => (await view(profile, "c1")).current?.status === "model_unavailable" && (await view(profile, "c1")).runs.length === 2, "второй отказ");
  assert.match((await view(profile, "c1")).current.notes[0], /провайдер недоступен/u);
  profile.setModels(["claude-fable-5-2", "claude-opus-5-5"]);
  await profile.call("contractReview.retry", { contractId: "c1" });
  await profile.thread(1);
  // The Spanish lease has neither an IBAN nor an e-mail: it reaches the agent as written, CIF and DNI included (review 3).
  assert.match(taskOf(profile.spawned[0].args.prompt).contractText, /CIF B12345674/u);
  assert.match(taskOf(profile.spawned[0].args.prompt).contractText, /DNI 12345678Z/u);
});

test("инструмент: чужой тред, проект, запрос — отказ; неверные аргументы — понятная ошибка; тред без ответа — сбой; одна оценка за раз", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  await profile.contract("c2");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  await profile.attach("c2-v1", docxOf(leaseText), "b.docx", docx);
  const second = await view(profile, "c2");
  assert.deepEqual([second.current.status, second.queuePosition], ["queued", 1]);
  const answer = honestAssessment(profile.requestOf(0));
  assert.match(said(await profile.tool("ledger_contract_assessment", answer, "thread-other")), /недоступен/u);
  assert.match(said(await profile.tool("ledger_contract_assessment", answer, profile.spawned[0].id, "proj-other")), /недоступен/u);
  assert.match(said(await profile.tool("ledger_contract_assessment", { ...answer, requestId: crypto.randomUUID() }, profile.spawned[0].id)), /недоступен/u);
  const refused = await profile.tool("ledger_contract_assessment", { ...answer, risks: "не массив" }, profile.spawned[0].id);
  assert.match(JSON.stringify(refused), /risks: строка не разбирается как JSON-массив/u);
  // The assessor's thread ends without an answer: the run fails, the queue moves on.
  await profile.harness.behavior.emitThreadEvent("thread.idle", { thread: { id: profile.spawned[0].id } as never, lastAssistantText: null });
  await until(async () => (await view(profile, "c1")).current?.status === "failed", "сбой без ответа");
  assert.match((await view(profile, "c1")).current.notes.join(" "), /Тред оценщика завершил работу, не сдав оценку/u);
  await profile.thread(2);
  assert.equal((await view(profile, "c2")).current.status, "assessing");
  assert.deepEqual((await view(profile, "c1")).actions, { assess: false, again: false, retry: true });
});

test("протокол: исключить, своя редакция, повтор решения ничего не меняет; выгрузка XLSX и PDF с подставленными значениями", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  const answer = honestAssessment(profile.requestOf(0));
  // A protocol item whose counterparty wording carries an identifier: the export shows the value, not the label.
  answer.disagreements.push({ clause: "2.2", quote: "Payment by bank transfer to IBAN [IBAN-1].", proposed: "Payment by bank transfer to IBAN [IBAN-1] within 15 days.",
    proposedRu: "Оплата переводом на IBAN [IBAN-1] в течение 15 дней.", reason: "Срок оплаты." });
  await profile.tool("ledger_contract_assessment", answer, profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  const { assessment } = await view(profile, "c1");
  const decide = (itemId: string, state: string, ownerText: string | null) => profile.call("contractReview.decide",
    { contractId: "c1", assessmentId: assessment.id, itemId, state, ownerText });
  assert.deepEqual(await decide("item-1", "exclude", null), { changed: true });
  assert.deepEqual(await decide("item-1", "exclude", null), { changed: false });
  assert.deepEqual(await decide("item-2", "include", "Liability is capped at the fees of one month."), { changed: true });
  const after = (await view(profile, "c1")).assessment.protocol;
  assert.deepEqual(after.map((row: any) => [row.itemId, row.state, row.own]), [["item-1", "exclude", false], ["item-2", "include", true], ["item-3", "include", false]]);
  assert.equal(after[1].modelProposed, "The Contractor's total liability shall not exceed the fees paid in the preceding three months.");
  assert.equal(after[2].counterparty, "Payment by bank transfer to IBAN ES91 2100 0418 4502 0005 1332.");

  const xlsx = await profile.call("contractReview.export", { contractId: "c1", assessmentId: assessment.id, format: "xlsx" });
  const sheet = readZip(Buffer.from(xlsx.contentBase64, "base64")).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  for (const text of ["ПРОТОКОЛ РАЗНОГЛАСИЙ", "к договору Д-c1", "Учебное дело — исполнитель", "Учебный клиент c1 — заказчик", "Дата: 06.12.2026",
    "Редакция Учебное дело", "Liability is capped at the fees of one month.", "ES91 2100 0418 4502 0005 1332", "Учебное дело: ____________________"]) {
    assert.ok(sheet.includes(text), text);
  }
  assert.equal(sheet.includes("[IBAN-1]"), false);
  // The coordinator's decision (review 1): the protocol is signed by the parties — no «не юридическое заключение» inside.
  assert.equal(/юридическ/iu.test(sheet), false);
  assert.equal(sheet.includes("Invoices are payable within 15 days"), false);
  const file = await profile.call("contractReview.export", { contractId: "c1", assessmentId: assessment.id, format: "pdf" });
  const lines = (await pdfLines(Buffer.from(file.contentBase64, "base64"))).join("\n");
  // A real table (the invoices' layout since main 6973070b): header row, a numbered row per item, values put back.
  for (const text of ["ПРОТОКОЛ РАЗНОГЛАСИЙ", "Договор Д-c1", "Учебное дело — исполнитель", "Учебный клиент c1 — заказчик", "Дата 06.12.2026",
    "№ Пункт Редакция контрагента Редакция Учебное дело Обоснование", "ПОДПИСИ"]) assert.ok(lines.includes(text), text);
  assert.match(lines, /^1 4\.1 The Contractor shall/mu);
  assert.ok(lines.replace(/\s+/gu, " ").includes("ES91 2100 0418 4502 0005 1332"));
  assert.equal(/юридическ/iu.test(lines), false);
});

test("RPC оценки — только в сеансе владельца", async t => {
  const profile = await configured(t);
  await assert.rejects(profile.harness.behavior.callRpc("contractReview.pending", {}), /forbidden|сеанс|Сеанс/u);
});

test("истёк срок запроса оценщика — «не удалось» и «Повторить»; тред проверяющего упал — оценка готова без проверки", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  t.mock.timers.tick(121 * 60_000);
  await profile.relogin();
  assert.match(said(await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id)), /недоступен/u);
  const expired = await view(profile, "c1");
  assert.deepEqual([expired.current.status, expired.actions.retry], ["expired", true]);
  await profile.call("contractReview.retry", { contractId: "c1" });
  await profile.thread(2);
  assert.equal(profile.db.prepare("SELECT json_extract(body, '$.status') AS status FROM ledger_contract_review_runs ORDER BY queued_at LIMIT 1").get()?.status, "expired");
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(1)), profile.spawned[1].id);
  await profile.thread(3);
  await profile.harness.behavior.emitThreadEvent("thread.failed", { thread: { id: profile.spawned[2].id } as never, error: "provider crashed" });
  const done = await view(profile, "c1");
  assert.deepEqual([done.current.status, done.current.reviewMissing, done.assessment.reviewMissing, done.assessment.verdicts.length], ["done", true, true, 0]);
  assert.match(done.current.notes.join(" "), /Тред проверяющего остановился с ошибкой: provider crashed, не сдав вердиктов/u);
});

test("оценка, где проверка цитат отклонила всё, не заменяет прежнюю: версия «не принята», причина видна, текущая — прежняя", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  const first = (await view(profile, "c1")).assessment;
  await profile.call("contractReview.markSeen", { contractId: "c1", assessmentId: first.id });
  await profile.call("contractReview.start", { contractId: "c1", again: true });
  await profile.thread(3);
  const bogus = honestAssessment(profile.requestOf(2));
  const invent = "This sentence is not in the contract at all.";
  bogus.terms = bogus.terms.map(row => ({ ...row, quote: invent }));
  bogus.risks = bogus.risks.map(row => ({ ...row, quote: invent }));
  bogus.disagreements = bogus.disagreements.map(row => ({ ...row, quote: invent }));
  assert.match(said(await profile.tool("ledger_contract_assessment", bogus, profile.spawned[2].id)), /не принята: все пункты отклонены/u);
  const shown = await view(profile, "c1");
  assert.equal(profile.spawned.length, 3);
  assert.equal(shown.current.status, "not_accepted");
  assert.equal(shown.current.notAcceptedReason, "all_rejected");
  assert.match(shown.current.notes.join(" "), /Оценка не принята: все пункты отклонены проверкой цитат \(8\)/u);
  assert.equal(shown.assessment.version, 1);
  assert.deepEqual(shown.versions.map((row: any) => [row.version, row.notAccepted]), [[2, true], [1, false]]);
  assert.deepEqual(shown.actions, { assess: false, again: true, retry: true });
  assert.deepEqual((await profile.call("contractReview.pending")).items, []);
});

test("проверка 2 и 3: DOCX с длинным тире и « - » — в разобранном задании нет IBAN; выключенная настройка — текст как есть; метки хранятся по версии", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  const written = `${servicesText}\n8. Bank\n8.1 Account ES12–3456–7890–1234–5678–9012 and backup ES91–2100–0418–4502–0005–1332; reserve ЕS91 - 2100 - 0418 - 4502 - 0005 - 1332; DNI 12–345–678–Z; tel 600–123–456.`;
  await profile.attach("c1-v1", docxOf(written), "a.docx", docx);
  await profile.thread(1);
  const task = taskOf(profile.spawned[0].args.prompt).contractText;
  assert.deepEqual(leaked(task, ["ES91–2100–0418–4502–0005–1332", "ЕS91 - 2100 - 0418 - 4502 - 0005 - 1332", ...fixtureIdentifiers]), []);
  // ES12 3456… has a wrong checksum: it is no IBAN and stays as written; the DNI and the phone reach the model (review 3).
  assert.ok(task.includes("DNI 12–345–678–Z"));
  assert.ok(task.includes("ES12–3456–7890–1234–5678–9012"));
  assert.ok(task.includes("600–123–456"));
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  const first = (await view(profile, "c1")).assessment;
  assert.equal(first.body.parties.items[1].label, "Juan Ejemplo Ficticio (contractor@example.com)");
  // Later rules (a damaged or rewritten table of the file) do not change what an earlier version shows.
  profile.db.exec(`UPDATE ledger_contract_review_texts SET labels='{"[EMAIL-1]":"OTRO VALOR"}'`);
  assert.equal((await profile.call("contractReview.version", { contractId: "c1", assessmentId: first.id })).body.parties.items[1].label,
    "Juan Ejemplo Ficticio (contractor@example.com)");

  const { settings } = await profile.call("contractReview.settings");
  await profile.call("contractReview.saveSettings", { ...settings, maskNumbers: false });
  await profile.call("contractReview.start", { contractId: "c1", again: true });
  await profile.thread(3);
  const plain = taskOf(profile.spawned[2].args.prompt).contractText;
  assert.ok(plain.includes("contractor@example.com") && plain.includes("ES91 2100 0418 4502 0005 1332"));
  assert.match((await view(profile, "c1")).current.notes.join(" "), /IBAN и почта не скрывались: настройка «Скрывать IBAN и почту» выключена/u);
});

test("проверка 2: пустая оценка не заменяет прежнюю — версия «Не принята: пустой ответ»", { timeout: 60_000 }, async t => {
  const profile = await configured(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  await profile.call("contractReview.start", { contractId: "c1", again: true });
  await profile.thread(3);
  const empty = { ...honestAssessment(profile.requestOf(2)), terms: [], risks: [], disagreements: [] };
  assert.match(said(await profile.tool("ledger_contract_assessment", empty, profile.spawned[2].id)), /не принята: пустой ответ/u);
  const shown = await view(profile, "c1");
  assert.equal(shown.current.status, "not_accepted");
  // The tab names the real reason (review 3): the run carries it.
  assert.equal(shown.current.notAcceptedReason, "empty");
  assert.match(shown.current.notes.join(" "), /Оценка не принята: пустой ответ \(ни одного условия, риска и пункта протокола\)/u);
  assert.equal(shown.assessment.version, 1);
  assert.equal(profile.spawned.length, 3);
});

test("решение владельца 06.12.2026: по умолчанию скрытие выключено — текст договора, включая IBAN и почту, уходит модели как есть", { timeout: 60_000 }, async t => {
  const profile = await reviewProfile(t);
  const { settings } = await profile.call("contractReview.settings");
  assert.equal(settings.maskNumbers, false);
  await profile.call("contractReview.saveSettings", { ...settings, projectId });
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  const task = taskOf(profile.spawned[0].args.prompt).contractText;
  for (const value of ["ES91 2100 0418 4502 0005 1332", "contractor@example.com", "NIE X1234567L"]) assert.ok(task.includes(value), value);
  assert.equal(/\[(?:IBAN|EMAIL)-\d+\]/u.test(task), false);
  assert.equal((await view(profile, "c1")).current.unmasked, true);
  // Review 4: the task says nothing about labels; a label the model writes anyway is shown as it is, never substituted.
  assert.equal(/заменены метками/u.test(profile.spawned[0].args.prompt), false);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  assert.equal(/заменены метками/u.test(profile.spawned[1].args.prompt), false);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  assert.equal((await view(profile, "c1")).assessment.body.parties.items[1].label, "Juan Ejemplo Ficticio ([EMAIL-1])");
});
