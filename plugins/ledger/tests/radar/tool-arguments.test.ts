// The radar's agent tools as a provider sees them: a JSON Schema with an object root (BB's Claude Code provider replaces
// any other root with an empty `{ type: "object" }`), arguments the handler reads itself with errors that name the field,
// tolerance to the usual distortions, and «no source access» that cannot close a run by mistake. Synthetic norms only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFindingsArguments, readVerdictsArguments } from "../../src/core/radar/arguments.ts";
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
  assert.equal(run.rejections[0].title, "Аргументы исследователя");
  assert.match(run.rejections[0].reason, /^findings\[0\]\.topic: обязательное поле/u);
  assert.deepEqual(run.rejections[1], { title: "Аргументы исследователя", reason: "no_source_access после отклонённой попытки: Доступ был: сдайте находки или пустую пачку с final: true." });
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
  for (const example of researcherExamples) {
    assert.equal(example.requestId, radar.requestOf(0));
    assert.equal(readFindingsArguments(example).ok, true, JSON.stringify(readFindingsArguments(example)));
  }
  assert.equal(researcherExamples[0].findings.length, 1);
  assert.deepEqual(researcherExamples[1], { requestId: radar.requestOf(0), findings: [], final: true });
  const verifierExamples = examples(verifier);
  assert.equal(verifierExamples.length, 1);
  assert.equal(verifierExamples[0].requestId, radar.requestOf(1));
  assert.equal(readVerdictsArguments(verifierExamples[0]).ok, true, JSON.stringify(readVerdictsArguments(verifierExamples[0])));
});
