// Hostile input to the opportunity tools and look-alikes of the R2 domains, as for the watch's tools in R1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maxErrorLength } from "../../src/core/radar/arguments.ts";
import { readOpportunitiesArguments, readOpportunityVerdictsArguments } from "../../src/core/radar/opportunity-arguments.ts";
import { allowedSourceUrl, radarDomains } from "../../src/core/radar/sources.ts";
import { radarProfile } from "./fixture.ts";
import { scholarship } from "./opportunity-fixture.ts";

const requestId = "0b6f3c1e-8d1a-4c1e-9b7a-2f6d5e4c3b2a";
const error = (read: { ok: boolean; error?: string }) => (read.ok ? "" : read.error) ?? "";

test("враждебные аргументы возможностей: типы, пределы, гигантские строки и массивы, прототипные ключи — понятный отказ не длиннее 1 000 знаков", () => {
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: [{ ...scholarship(), title: 7 }] })),
    "opportunities[0].title: ожидалось: строка.");
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: [scholarship({ title: "я".repeat(1_000_000) })] })),
    "opportunities[0].title: не больше 200 знаков.");
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: Array.from({ length: 10_000 }, () => scholarship()) })),
    "opportunities: не больше 20 элементов.");
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: [scholarship({ conditions: Array.from({ length: 13 },
    () => scholarship().conditions[0]) })] })), "opportunities[0].conditions: не больше 12 элементов.");
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: [scholarship({ benefit: { minor: "-5", text: "x" } })] })),
    "opportunities[0].benefit.minor: целое число евроцентов строкой, например \"6000\".");
  assert.equal(error(readOpportunitiesArguments({ requestId, final: true, opportunities: [scholarship({ period: "2026-2027" })] })),
    "opportunities[0].period: неверный формат (regex).");
  // Keys like __proto__ arrive as own keys of parsed JSON: refused as extra fields, never merged into anything.
  const proto = JSON.parse(`{"requestId":"${requestId}","final":true,"opportunities":[${JSON.stringify(scholarship()).slice(0, -1)},"__proto__":{"admin":true},"constructor":{"x":1}}]}`);
  assert.equal(error(readOpportunitiesArguments(proto)), "opportunities[0]: лишние поля: __proto__, constructor.");
  assert.equal(({} as { admin?: boolean }).admin, undefined);
  const keys = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`${"k".repeat(200)}${index}`, index]));
  const many = error(readOpportunitiesArguments({ requestId, final: true, opportunities: [{ ...scholarship(), ...keys }] }));
  assert.ok(many.length <= maxErrorLength && many.startsWith("opportunities[0]: лишние поля: ") && many.includes("и ещё 4995"), many.slice(0, 120));
  const everything = error(readOpportunitiesArguments({ requestId, final: "maybe", note: 5, outcome: "x", opportunities: Array.from({ length: 20 },
    () => ({ title: 1, sources: "x".repeat(100_000) })) }));
  assert.ok(everything.length <= maxErrorLength, String(everything.length));
  assert.equal(error(readOpportunitiesArguments(null)), "(аргументы): ожидалось: объект.");
  assert.equal(error(readOpportunitiesArguments([])), "(аргументы): ожидалось: объект.");

  assert.equal(error(readOpportunityVerdictsArguments({ requestId, final: true, verdicts: [{ proposalId: "p1", verdict: "confirmed", note: "", sources: [],
    conditions: [{ index: 99, confirms: true, note: "" }] }] })), "verdicts[0].conditions[0].index: не больше 11.");
  assert.equal(error(readOpportunityVerdictsArguments({ requestId, final: true, verdicts: Array.from({ length: 51 }, () => ({ proposalId: "p1",
    verdict: "confirmed", note: "", sources: [], conditions: [] })) })), "verdicts: не больше 50 элементов.");
  assert.equal(error(readOpportunityVerdictsArguments({ requestId, final: true, verdicts: [{ proposalId: "p1", verdict: "yes", note: "", sources: [],
    conditions: [] }] })), "verdicts[0].verdict: допустимо: confirmed | rejected.");
});

test("ответ инструмента возможностей на враждебный вызов из своего треда — отказ с ошибкой не длиннее 1 000 знаков", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runOpportunities");
  const keys = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`${"x".repeat(500)}${index}`, "y".repeat(1000)]));
  const answer = await radar.tool("ledger_radar_opportunities", { requestId: radar.requestOf(0), final: true, opportunities: [{ ...scholarship(), ...keys }],
    ...keys }, radar.spawned[0].id) as { isError: boolean; content: { text: string }[] };
  assert.equal(answer.isError, true);
  assert.ok(answer.content[0].text.length <= 1000, String(answer.content[0].text.length));
  assert.match(answer.content[0].text, /^Аргументы не приняты: /u);
});

test("обманки для доменов R2 отклоняются, настоящие ссылки проходят", () => {
  for (const url of ["https://agaur.gencat.cat/ca/beques", "https://www.universitats.gencat.cat/x", "https://www.educacionfpydeportes.gob.es/becas",
    "https://www.becaseducacion.gob.es/", "https://tramits.gencat.cat/ca/tramits/1", "https://atc.gencat.cat/ca/tributs/irpf", "https://www.sepe.es/x",
    "https://www.ipyme.org/es-ES/x"]) assert.equal(allowedSourceUrl(url, radarDomains), true, url);
  for (const url of ["https://agaur.gencat.cat.evil.com/beques", "https://fakeagaur.gencat.cat/", "https://universitats-gencat.cat/",
    "http://www.educacionfpydeportes.gob.es/becas", "https://becaseducacion.gob.es:8443/", "https://user:pass@tramits.gencat.cat/",
    "https://atc.gencat.cat@evil.com/", "https://sepe.es.attacker.net/", "https://ipyme.org.evil/", "https://xipyme.org/", "https://sepe.es%2F@evil.com/",
    "javascript:alert(1)//sepe.es", "https://atc.gencat.cat/%E0%A4%A"]) assert.equal(allowedSourceUrl(url, radarDomains), false, url);
});
