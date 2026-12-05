// The radar's agent tools as a provider sees them: BB's Claude Code provider (`normalizeInputSchema`) sends the model
// an object-rooted JSON Schema as is and replaces any other root with an empty `{ type: "object" }`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { radarProfile } from "./fixture.ts";

const findingKeys = ["topic", "title", "summary", "sources", "effect", "impact", "legal", "continues"];
const sourceKeys = ["url", "authority", "publicationId", "publishedOn", "quote"];
const verdictKeys = ["proposalId", "verdict", "sources", "note"];
const sourceVerdictKeys = ["url", "opened", "confirms", "note"];
const opportunityKeys = ["applyUrl", "beneficiary", "benefit", "conditions", "continues", "documents", "kind", "nextWindow", "period", "program",
  "sources", "summary", "title", "topic", "window"];
const conditionKeys = ["fact", "members", "op", "region", "text", "value", "who"];

/** What BB's Claude Code provider sends the model (`normalizeInputSchema`: an object root or an empty object). */
const asProviderSees = (schema: any) => schema !== null && typeof schema === "object" && schema.type === "object" ? schema : { type: "object" };
const items = (schema: any) => schema.items ?? schema.anyOf?.find((row: any) => row.type === "array")?.items;

test("схема каждого инструмента плагина — объект с непустыми properties и required, как его увидит провайдер", async t => {
  const radar = await radarProfile(t);
  const tools = radar.harness.inspection.registrations.agentTools;
  assert.ok(tools.length >= 5);
  for (const tool of tools) {
    const schema = asProviderSees(tool.inputSchema);
    assert.equal(schema.type, "object", tool.name);
    assert.ok(Object.keys(schema.properties ?? {}).length > 0, `${tool.name}: properties`);
    assert.ok((schema.required ?? []).length > 0, `${tool.name}: required`);
  }
  const findings = asProviderSees(tools.find(tool => tool.name === "ledger_radar_findings")!.inputSchema);
  assert.deepEqual(Object.keys(findings.properties).sort(), ["final", "findings", "note", "outcome", "requestId"]);
  assert.deepEqual(findings.required, ["requestId"]);
  const finding = items(findings.properties.findings);
  assert.deepEqual(Object.keys(finding.properties).sort(), [...findingKeys].sort());
  assert.deepEqual([...finding.required].sort(), [...findingKeys].sort());
  assert.deepEqual(Object.keys(items(finding.properties.sources).properties).sort(), [...sourceKeys].sort());
  assert.deepEqual(findings.properties.final.type, "boolean");
  assert.deepEqual(findings.properties.outcome.enum, ["findings", "no_source_access"]);

  const verdicts = asProviderSees(tools.find(tool => tool.name === "ledger_radar_verdicts")!.inputSchema);
  assert.deepEqual(Object.keys(verdicts.properties).sort(), ["final", "note", "outcome", "requestId", "verdicts"]);
  assert.deepEqual(verdicts.required, ["requestId"]);
  const verdict = items(verdicts.properties.verdicts);
  assert.deepEqual(Object.keys(verdict.properties).sort(), [...verdictKeys].sort());
  assert.deepEqual(Object.keys(items(verdict.properties.sources).properties).sort(), [...sourceVerdictKeys].sort());

  const opportunities = asProviderSees(tools.find(tool => tool.name === "ledger_radar_opportunities")!.inputSchema);
  assert.deepEqual(Object.keys(opportunities.properties).sort(), ["final", "note", "opportunities", "outcome", "requestId"]);
  assert.deepEqual(opportunities.required, ["requestId"]);
  const opportunity = items(opportunities.properties.opportunities);
  assert.deepEqual([...opportunity.required].sort(), opportunityKeys);
  assert.deepEqual([...items(opportunity.properties.conditions).required].sort(), conditionKeys);
  assert.deepEqual(Object.keys(items(opportunity.properties.sources).properties).sort(), [...sourceKeys].sort());

  const opportunityVerdicts = asProviderSees(tools.find(tool => tool.name === "ledger_radar_opportunity_verdicts")!.inputSchema);
  assert.deepEqual(Object.keys(opportunityVerdicts.properties).sort(), ["final", "note", "outcome", "requestId", "verdicts"]);
  const opportunityVerdict = items(opportunityVerdicts.properties.verdicts);
  assert.deepEqual([...opportunityVerdict.required].sort(), ["conditions", "note", "proposalId", "sources", "verdict"]);
  assert.deepEqual([...items(opportunityVerdict.properties.conditions).required].sort(), ["confirms", "index", "note"]);
});
