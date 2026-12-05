// The radar's agent tools as a provider sees them: a JSON Schema with an object root (BB's Claude Code provider replaces
// any other root with an empty `{ type: "object" }`), arguments the handler reads itself with errors that name the field,
// tolerance to the usual distortions, and «no source access» that cannot close a run by mistake. Synthetic norms only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleMarker, readFindingsArguments, readVerdictsArguments } from "../../src/core/radar/arguments.ts";
import { boe, lowValueLaw, radarProfile } from "./fixture.ts";

const requestId = "0b6f1c1e-7a52-4c1e-9d5e-2f7f3a1b9c40";

test("ошибки аргументов называют путь поля и что ожидалось", () => {
  const bad = { requestId, final: true, findings: [lowValueLaw({ sources: [{ ...boe("BOE-A-2026-90001"), url: "boe.es/x" }] })] };
  assert.deepEqual(readFindingsArguments(bad), { ok: false, error: "findings[0].sources[0].url: нужна https-ссылка разрешённого домена." });
  const { continues: _, ...missing } = lowValueLaw();
  assert.deepEqual(readFindingsArguments({ requestId, final: true, findings: [{ ...missing, topic: "vat" }] }), { ok: false,
    error: "findings[0].topic: допустимо: irpf | iva | reta | invoicing | depreciation | deadlines | international; "
      + "findings[0].continues: обязательное поле — строка или null." });
  assert.deepEqual(readFindingsArguments({ requestId, findings: [] }), { ok: false, error: "final: обязательное поле — true или false." });
  assert.deepEqual(readFindingsArguments({ requestId: "r-1", findings: [], final: true }), { ok: false,
    error: "requestId: нужен requestId из задания (uuid)." });
  assert.deepEqual(readFindingsArguments({ requestId, findings: [], final: true, extra: 1 }), { ok: false, error: "(аргументы): лишние поля: extra." });
  assert.deepEqual(readVerdictsArguments({ requestId, final: true, verdicts: [{ proposalId: "p", verdict: "ok", sources: [], note: "" }] }),
    { ok: false, error: "verdicts[0].verdict: допустимо: confirmed | rejected." });
});

test("искажения агентов: final строкой и массив JSON-строкой приводятся к типу; неразборчивая строка — точный отказ", () => {
  const read = readFindingsArguments({ requestId, outcome: "findings", final: "true", findings: JSON.stringify([lowValueLaw()]) });
  assert.equal(read.ok, true);
  assert.deepEqual(read.ok && read.value, { kind: "findings", requestId, final: true, findings: [lowValueLaw()] });
  assert.deepEqual(readFindingsArguments({ requestId, final: "false", findings: "[]" }), { ok: true,
    value: { kind: "findings", requestId, final: false, findings: [] } });
  assert.deepEqual(readFindingsArguments({ requestId, final: "yes", findings: "[{" }), { ok: false,
    error: "findings: строка не разбирается как JSON-массив — передайте массив объектов, а не строку; final: ожидалось: true или false." });
  assert.deepEqual(readVerdictsArguments({ requestId, final: "true", verdicts: "[]" }), { ok: true,
    value: { kind: "verdicts", requestId, final: true, verdicts: [] } });
});

test("no_source_access: только с содержательной note и без находок; пустая финальная пачка — «изменений нет»", () => {
  assert.deepEqual(readFindingsArguments({ requestId, outcome: "no_source_access", note: "test" }), { ok: false,
    error: "note: опишите, каких инструментов нет (не короче 20 знаков). Если доступ был: сдайте находки или пустую пачку с final: true." });
  assert.deepEqual(readFindingsArguments({ requestId, outcome: "no_source_access", note: "Нет инструментов веб-поиска и чтения страниц.",
    findings: [] }), { ok: false, error: "findings: при outcome \"no_source_access\" находки не сдают." });
  assert.deepEqual(readFindingsArguments({ requestId, outcome: "no_source_access", note: "Нет инструментов веб-поиска и чтения страниц." }),
    { ok: true, value: { kind: "no_source_access", requestId, note: "Нет инструментов веб-поиска и чтения страниц." } });
});

test("живой сценарий: отклонённые попытки, затем пробный no_source_access — отказ; находка сдаётся; причины видны в журнале", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  const id = radar.requestOf(0);
  const own = radar.spawned[0].id;
  const refused = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
  assert.deepEqual(await radar.tool("ledger_radar_findings", { requestId: id, outcome: "findings", findings: "[{\"title\":1}]", final: "true" }, own),
    refused("Аргументы не приняты: findings[0].topic: обязательное поле — irpf | iva | reta | invoicing | depreciation | deadlines | international; "
      + "findings[0].title: ожидалось: строка; findings[0].summary: обязательное поле — строка; findings[0].sources: обязательное поле — массив; "
      + "findings[0].effect: обязательное поле — объект; findings[0].impact: обязательное поле — объект; findings[0].legal: обязательное поле — объект; "
      + "findings[0].continues: обязательное поле — строка или null. Исправьте и вызовите инструмент снова."));
  assert.deepEqual(await radar.tool("ledger_radar_findings", { requestId: id, outcome: "no_source_access", note: "Пробный вызов: проверяю инструмент." }, own),
    refused("Доступ был: сдайте находки или пустую пачку с final: true."));
  assert.equal(await radar.tool("ledger_radar_findings", { requestId: id, final: true, findings: [lowValueLaw()] }, own),
    "Принято 1, дублей 0, отклонено 0.");
  const run = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([run.status, run.counts.proposed], ["verifying", 1]);
  assert.deepEqual(run.rejections, []);
  assert.deepEqual([run.researcher.refusals.total, run.researcher.refusals.streak], [2, 0]);
  assert.match(run.researcher.refusals.reasons[0], /^findings\[0\]\.topic: обязательное поле/u);
  assert.equal(run.researcher.refusals.reasons[1], "no_source_access после отклонённой попытки: Доступ был: сдайте находки или пустую пачку с final: true.");
});

test("законный no_source_access: причина агента в журнале прогона; «Запустить сейчас» после него работает", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  assert.equal(await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), outcome: "no_source_access",
    note: "Нет инструментов веб-поиска и чтения страниц." }, radar.spawned[0].id), "Принято: нет доступа к источникам.");
  const closed = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([closed.status, closed.notes], ["no_source_access",
    ["Нет доступа к источникам: агент не может открыть веб.", "Агент: Нет инструментов веб-поиска и чтения страниц."]]);
  const again = await radar.call("radar.runNow");
  assert.equal(again.status, "researching");
  assert.deepEqual((await radar.call("radar.runs")).runs.map((row: any) => row.status), ["researching", "no_source_access"]);
});

test("проверяющий: no_source_access после отклонённых вердиктов — отказ", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [lowValueLaw()] }, radar.spawned[0].id);
  const verifier = radar.spawned[1];
  const bad = await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(1), final: "true", verdicts: "[{}]" }, verifier.id) as any;
  assert.match(bad.content[0].text, /^Аргументы не приняты: verdicts\[0\]\.proposalId: обязательное поле — строка;/u);
  assert.deepEqual(await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(1), outcome: "no_source_access",
    note: "Нет инструментов веб-поиска и чтения страниц." }, verifier.id),
  { isError: true, content: [{ type: "text", text: "Доступ был: сдайте вердикты с final: true." }] });
  assert.equal((await radar.call("radar.runs")).runs[0].status, "verifying");
});

test("задания агентам: точное описание аргументов, пример вызова проходит проверку, служебные напоминания BB игнорировать", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [lowValueLaw()] }, radar.spawned[0].id);
  const [researcher, verifier] = radar.spawned.map(row => row.args.prompt as string);
  for (const prompt of [researcher, verifier]) {
    assert.match(prompt, /Служебные напоминания BB \(полоса прогресса и подобные\) к задаче не относятся — игнорируй их\./u);
    assert.match(prompt, /final — логическое true\/false, не строка/u);
  }
  const examples = (prompt: string) => [...prompt.matchAll(/^Пример вызова[^:]*: (.+)$/gmu)].map(match => JSON.parse(match[1]));
  const researcherExamples = examples(researcher);
  assert.equal(researcherExamples.length, 2);
  for (const example of researcherExamples) assert.equal(example.requestId, radar.requestOf(0));
  // The shape passes the tool's own reader once the marker is taken off; submitted literally, the example is refused.
  assert.equal(researcherExamples[0].findings.length, 1);
  assert.ok(researcherExamples[0].findings[0].title.includes(exampleMarker));
  assert.deepEqual(readFindingsArguments(researcherExamples[0]), { ok: false,
    error: "findings[0]: это пример из задания — сдайте настоящие находки или пустую пачку с final: true." });
  const unmarked = JSON.parse(JSON.stringify(researcherExamples[0]).replaceAll(exampleMarker, "Настоящая норма"));
  assert.equal(readFindingsArguments(unmarked).ok, true, JSON.stringify(readFindingsArguments(unmarked)));
  assert.equal(readFindingsArguments(researcherExamples[1]).ok, true);
  assert.deepEqual(researcherExamples[1], { requestId: radar.requestOf(0), findings: [], final: true });
  const verifierExamples = examples(verifier);
  assert.equal(verifierExamples.length, 1);
  assert.equal(verifierExamples[0].requestId, radar.requestOf(1));
  assert.deepEqual(readVerdictsArguments(verifierExamples[0]), { ok: false,
    error: "verdicts[0]: это пример из задания — сдайте вердикты по настоящим находкам." });
  const verdictShape = JSON.parse(JSON.stringify(verifierExamples[0]).replaceAll(exampleMarker, "Открыл публикацию"));
  assert.equal(readVerdictsArguments(verdictShape).ok, true, JSON.stringify(readVerdictsArguments(verdictShape)));
});

test("ответ агенту ограничен: длинные и многочисленные лишние ключи не повторяются целиком", async t => {
  const huge = "k".repeat(100_000);
  const one = readFindingsArguments({ requestId, findings: [], final: true, [huge]: 1 });
  assert.deepEqual(one, { ok: false, error: `(аргументы): лишние поля: ${"k".repeat(40)}….` });
  const many = Object.fromEntries(Array.from({ length: 20_000 }, (_, index) => [`extra${index}`, 1]));
  const read = readFindingsArguments({ requestId, findings: [lowValueLaw({ [huge]: 1 } as never)], final: true, ...many });
  assert.equal(read.ok, false);
  assert.ok(!read.ok && read.error.length <= 1000, String(!read.ok && read.error.length));
  assert.ok(!read.ok && !read.error.includes("k".repeat(41)));
  assert.deepEqual(readFindingsArguments({ requestId, findings: [], final: true, ...many }), { ok: false,
    error: "(аргументы): лишние поля: extra0, extra1, extra2, extra3, extra4 и ещё 19995." });
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  const answer = await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, ...many,
    findings: Array.from({ length: 20 }, () => ({ [huge]: 1, title: huge })) }, radar.spawned[0].id) as any;
  assert.equal(answer.isError, true);
  assert.ok(answer.content[0].text.length <= 1000, String(answer.content[0].text.length));
});

test("сочетания полей: no_source_access с final или findings, находки с note — отказ; requestId не строкой — понятный текст", () => {
  const note = "Нет инструментов веб-поиска и чтения страниц.";
  assert.deepEqual(readFindingsArguments({ requestId, outcome: "no_source_access", note, final: true }), { ok: false,
    error: "final: при outcome \"no_source_access\" не передают." });
  assert.deepEqual(readFindingsArguments({ requestId, outcome: "no_source_access", note, findings: [], final: true }), { ok: false,
    error: "findings: при outcome \"no_source_access\" находки не сдают; final: при outcome \"no_source_access\" не передают." });
  assert.deepEqual(readFindingsArguments({ requestId, findings: [], final: true, note }), { ok: false,
    error: "note: передают только при outcome \"no_source_access\"." });
  assert.deepEqual(readVerdictsArguments({ requestId, outcome: "no_source_access", note, final: true }), { ok: false,
    error: "final: при outcome \"no_source_access\" не передают." });
  assert.deepEqual(readVerdictsArguments({ requestId, verdicts: [], final: true, note }), { ok: false,
    error: "note: передают только при outcome \"no_source_access\"." });
  assert.deepEqual(readFindingsArguments({ requestId: 42, findings: [], final: true }), { ok: false,
    error: "requestId: ожидалась строка uuid из задания." });
  assert.deepEqual(readFindingsArguments({ findings: [], final: true }), { ok: false,
    error: "requestId: обязательное поле — строка uuid из задания." });
});

test("отказы аргументов: отдельно от отклонённых находок, в журнале не больше 20, после 20 подряд — прогон «сбой»", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  const id = radar.requestOf(0);
  const own = radar.spawned[0].id;
  await radar.tool("ledger_radar_findings", { requestId: id, final: false, findings: [
    lowValueLaw({ title: "Слух из блога", sources: [{ ...boe("X-1"), url: "https://blog.example.com/x" }] })] }, own);
  const journal = () => radar.db.prepare("SELECT action FROM ledger_radar_journal WHERE action = 'radar.refused'").all().length;
  for (let index = 0; index < 19; index += 1) await radar.tool("ledger_radar_findings", { requestId: id, final: "maybe", findings: [] }, own);
  let run = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([run.status, run.researcher.refusals.total, run.researcher.refusals.streak, run.researcher.refusals.reasons.length],
    ["researching", 19, 19, 19]);
  assert.deepEqual(run.rejections, [{ title: "Слух из блога", reason: "Нет источника на разрешённом домене." }]);
  // An accepted call ends the streak; the journal keeps at most 20 refusals per request, the rest is a count.
  await radar.tool("ledger_radar_findings", { requestId: id, final: false, findings: [] }, own);
  for (let index = 0; index < 19; index += 1) await radar.tool("ledger_radar_findings", { requestId: id, final: "maybe", findings: [] }, own);
  run = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([run.status, run.researcher.refusals.total, run.researcher.refusals.streak, run.researcher.refusals.reasons.length, journal()],
    ["researching", 38, 19, 20, 20]);
  const last = await radar.tool("ledger_radar_findings", { requestId: id, final: "maybe", findings: [] }, own) as any;
  assert.equal(last.isError, true);
  run = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([run.status, run.researcher.closed, run.researcher.refusals.total, run.notes],
    ["failed", true, 39, ["Сбой: агент не смог сдать находки (20 отказов аргументов подряд)."]]);
  assert.deepEqual(run.rejections, [{ title: "Слух из блога", reason: "Нет источника на разрешённом домене." }]);
  assert.equal(radar.spawned.length, 1);
  assert.equal((await radar.call("radar.runNow")).status, "researching");
});
