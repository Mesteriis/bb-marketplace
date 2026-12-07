// Audit (installed version) № 4 (func) and № 1–2 (tech): a closed IRPF year does not change by any write — only by the owner's
// explicit «открыть год заново» after its preview.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Annual = { resultMinor: string | null; filing?: unknown; notes: string[] };
const family = { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [{ birthYear: 2022 }] };
const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("irpf.saveFamily", family);
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  await call("irpf.saveSettings", { ...settings, filing: "joint", closed: true });
  return { call };
}
// K2b: an open year reads the books, a closed one keeps the calculation's figures — the source changes, the figures may not.
const figure = (view: Annual) => JSON.stringify({ ...view, notes: undefined, source: undefined, sourceReason: undefined });
const residence = { year: 2026, es: { status: "nonresident" }, ru: { status: "resident", daysInRussia: 200 }, source: "Синтетика",
  review: "needs_review", includeForeign: false, foreignCredit: null };
/** Every write of «IRPF» (a version of the escaso valor threshold never starts in the past: refused for 2026 anyway), «Налоги Испании», the archive, the questionnaire and residence that reaches a year's model 100. */
const writes: [string, object][] = [
  ["irpf.saveSettings", { ...settings, filing: "joint", withholdingMinor: "999", closed: true }],
  ["irpf.saveFiling", { year: 2026, filing: "individual" }],
  ["irpf.saveFamily", { ...family, spouseIncomeMinor: "4000000" }],
  ["irpf.saveResidence", residence],
  ["irpf.saveAsset", { id: null, title: "Ноутбук", group: "information", inServiceOn: "2026-07-01", costMinor: "150000", isNew: true, source: null }],
  ["spainTax.classify", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }],
  ["taxArchive.add", { kind: "period", id: "per-2026", taxpayerId: "tp", year: 2026, code: "0A" }],
];

test("закрытый 2026: смена резидентства и дохода супруги в анкете не меняет модель 100 за 2026", async t => {
  const { call } = await stand(t);
  const before = await call<Annual>("irpf.annual", { year: 2026 });
  assert.notEqual(before.resultMinor, "0");
  await call("irpf.saveFamily", { ...family, spouseResident: false });
  assert.equal(figure(await call<Annual>("irpf.annual", { year: 2026 })), figure(before));
  await call("irpf.saveFamily", { ...family, spouseIncomeMinor: "0" });
  assert.equal(figure(await call<Annual>("irpf.annual", { year: 2026 })), figure(before));
  // The current questionnaire stays the owner's: it is what an open year reads.
  assert.equal((await call<{ family: typeof family }>("irpf.family")).family.spouseIncomeMinor, "0");
});

test("закрытый 2026: irpf.saveSettings с другой подачей и удержаниями отказывает, результат прежний", async t => {
  const { call } = await stand(t);
  const before = await call<Annual>("irpf.annual", { year: 2026 });
  await assert.rejects(call("irpf.saveSettings", { ...settings, filing: "individual", withholdingMinor: "12345", closed: true }),
    { code: "invalid", message: /2026 год закрыт/u });
  await assert.rejects(call("irpf.saveSettings", { ...settings, closed: false }), { code: "invalid", message: /Открыть год заново/u });
  // The same settings again are no change.
  assert.equal((await call<{ changed: boolean }>("irpf.saveSettings", { ...settings, filing: "joint", closed: true })).changed, false);
  assert.equal(figure(await call<Annual>("irpf.annual", { year: 2026 })), figure(before));
});

test("страж: закрытый год не меняет ни один пишущий RPC irpf.*, spainTax.*, taxArchive.*, анкеты и резидентства — только «открыть заново» с предпросмотром", async t => {
  const { call } = await stand(t);
  const before = figure(await call<Annual>("irpf.annual", { year: 2026 }));
  const attempts = writes;
  for (const [method, input] of attempts) {
    await call(method, input).catch(() => undefined);
    assert.equal(figure(await call<Annual>("irpf.annual", { year: 2026 })), before, method);
  }
  // The owner's explicit reopening: the preview shows what changes, the confirmation opens the year.
  const preview = await call<{ token: string; text: string; beforeMinor: string | null; afterMinor: string | null }>("irpf.previewReopen", { year: 2026 });
  assert.match(preview.text, /Модель 100 за 2026/u);
  await assert.rejects(call("irpf.reopenYear", { year: 2026, confirmation: "0".repeat(64) }), { code: "conflict" });
  await call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  assert.equal((await call<{ closed?: boolean }>("irpf.settings", { year: 2026 })).closed, false);
  assert.notEqual(figure(await call<Annual>("irpf.annual", { year: 2026 })), before);
});

test("контроль стража: те же записи на открытом 2026 проходят, и подача, удержания, анкета и резидентство меняют модель 100", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("irpf.saveFamily", family);
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  const changing = new Set(["irpf.saveSettings", "irpf.saveFiling", "irpf.saveFamily", "irpf.saveResidence"]);
  for (const [method, input] of writes) {
    const before = figure(await call<Annual>("irpf.annual", { year: 2026 }));
    await call(method, method === "irpf.saveSettings" ? { ...input, closed: false } : input).catch(error => assert.fail(`${method}: ${error.message} ${JSON.stringify(error.data ?? error.issues ?? "")}`));
    if (changing.has(method)) assert.notEqual(figure(await call<Annual>("irpf.annual", { year: 2026 })), before, method);
  }
});

test("модель 100 за 2026 подана в архив: анкета зафиксирована, правка не меняет оценку; открыть год нельзя", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-05-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("irpf.saveFamily", family);
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  const before = figure(await call<Annual>("irpf.annual", { year: 2026 }));
  await call("taxArchive.add", { kind: "period", id: "per-0a", taxpayerId: "tp", year: 2026, code: "0A" });
  await call("taxArchive.add", { kind: "document", id: "doc-100", periodId: "per-0a", name: "100.pdf", contentType: "application/pdf",
    issuedOn: "2027-05-05", contentBase64: Buffer.from("%PDF-100").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-100", periodId: "per-0a", documentId: "doc-100", model: "100", formVersion: "2026",
    filingYear: 2027, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("irpf.saveFamily", { ...family, spouseResident: false });
  assert.equal(figure(await call<Annual>("irpf.annual", { year: 2026 })), before);
  await assert.rejects(call("irpf.previewReopen", { year: 2026 }), { code: "invalid", message: /complementaria/u });
});
