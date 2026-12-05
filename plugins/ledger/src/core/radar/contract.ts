// Wire contracts of «Фискальный радар»: the agents' two tools, the runs, the settings and the owner's radar.* RPC.
import { z } from "zod";
import { rulePreview } from "../irpf/contract.ts";
import { lowValueRuleWire } from "../irpf/low-value.ts";
import { finding, legalStatus, proposalState, submittedFinding, verdict } from "./model.ts";

const day = z.iso.date();
const requestId = z.uuidv4();

export const findingsTool = "ledger_radar_findings";
export const verdictsTool = "ledger_radar_verdicts";
/** At most per call and per run: a batch never floods the owner or the verifier. */
export const radarLimits = { perCall: 20, perRun: 50 } as const;

const noAccess = z.strictObject({ requestId, outcome: z.literal("no_source_access"), note: z.string().max(500) });
export const findingsReport = z.union([
  z.strictObject({ requestId, findings: submittedFinding.array().max(radarLimits.perCall), final: z.boolean() }),
  noAccess,
]);
export const verdictsReport = z.union([
  z.strictObject({ requestId, verdicts: verdict.array().max(radarLimits.perRun), final: z.boolean() }),
  noAccess,
]);

export const radarSettings = z.strictObject({
  /** The BB project the agents' threads open in; `null` — not chosen, nothing runs. */
  projectId: z.string().min(1).max(256).nullable(),
  providerId: z.string().min(1).max(80),
  researcherModel: z.string().min(1).max(120),
  verifierModel: z.string().min(1).max(120),
  /** 1 Monday … 7 Sunday, in Madrid. */
  weekday: z.int().min(1).max(7),
  hour: z.int().min(0).max(23),
  /** A law entering into force within this many days is pushed. */
  urgentDays: z.int().min(0).max(90),
  /** How long an agent's request stays valid. */
  requestTtlMinutes: z.int().min(10).max(720),
});
export type RadarSettings = z.output<typeof radarSettings>;
export const defaultRadarSettings: RadarSettings = { projectId: null, providerId: "claude-code", researcherModel: "claude-sonnet-5-5",
  verifierModel: "claude-opus-5-5", weekday: 1, hour: 7, urgentDays: 21, requestTtlMinutes: 120 };

export const runStatus = z.enum(["researching", "verifying", "done", "no_result", "no_source_access", "failed", "expired"]);
export type RunStatus = z.output<typeof runStatus>;
const agentRequest = z.strictObject({
  requestId, projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256).nullable(), model: z.string(),
  expiresAt: z.iso.datetime(), closed: z.boolean(),
});
export type AgentRequest = z.output<typeof agentRequest>;
export const radarRun = z.strictObject({
  id: z.uuidv4(),
  trigger: z.enum(["schedule", "manual"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  status: runStatus,
  researcher: agentRequest,
  verifier: agentRequest.nullable(),
  counts: z.strictObject({ proposed: z.int().nonnegative(), verified: z.int().nonnegative(), rejected: z.int().nonnegative(),
    duplicates: z.int().nonnegative(), droppedSources: z.int().nonnegative(), pushed: z.int().nonnegative() }),
  /** Refused by the tool, with the reason. */
  rejections: z.strictObject({ title: z.string(), reason: z.string() }).array().max(100),
  notes: z.string().max(500).array().max(20),
});
export type RadarRun = z.output<typeof radarRun>;

const action = z.enum(["acknowledge", "assess_impact", "create_rule_version", "end_rule_version", "needs_code_change", "dismiss", "snooze"]);
export const findingView = z.strictObject({
  finding, queued: z.boolean(), state: finding.shape.state, mode: z.string(), moneyShown: z.boolean(), actions: action.array(),
  path: z.enum(["versioned", "code"]), rule: z.string().nullable(), legalText: z.string(),
  verdicts: z.strictObject({ proposalId: z.string(), state: proposalState, legal: legalStatus, at: z.iso.datetime(), verdict: verdict.nullable() }).array(),
});
export type FindingView = z.output<typeof findingView>;

const catalogRow = z.strictObject({ id: z.string(), module: z.string(), quantity: z.string(), value: z.string(),
  sources: z.strictObject({ label: z.string(), url: z.string() }).array(), reviewedOn: day.nullable(), path: z.enum(["versioned", "code"]) });
const proposalRow = z.strictObject({ id: z.string(), title: z.string(), state: proposalState, legal: legalStatus, reason: z.string().nullable() });
export const runView = radarRun.extend({ proposals: proposalRow.array() });

const id = z.string().min(1).max(80);
export const radarRpcSchemas = {
  /** The owner's queue (verified, returned, snoozed past their day) and the decided findings; nothing proposed. */
  "radar.findings": { input: z.strictObject({}), output: z.strictObject({ queue: findingView.array(), decided: findingView.array() }) },
  "radar.finding": { input: z.strictObject({ id }), output: findingView },
  /** The owner's decision; the same decision again changes nothing. */
  "radar.decide": {
    input: z.strictObject({ id, decision: z.enum(["acknowledge", "dismiss", "snooze", "needs_code_change"]), until: day.nullable() }),
    output: z.strictObject({ finding: findingView, changed: z.boolean() }),
  },
  /** The preview of a threshold version from a finding (published: impact only; in force or repealed: before saving). */
  "radar.previewRule": { input: z.strictObject({ id, rule: lowValueRuleWire }), output: rulePreview },
  /** The owner's version from a finding in force or repealed; a repeat creates no second version. */
  "radar.saveRule": {
    input: z.strictObject({ id, rule: lowValueRuleWire }),
    output: z.strictObject({ finding: findingView, versionId: z.string(), changed: z.boolean() }),
  },
  "radar.runs": {
    input: z.strictObject({}),
    output: z.strictObject({ runs: runView.array(), active: z.boolean(), settings: radarSettings, domains: z.string().array(),
      catalog: catalogRow.array() }),
  },
  /** Start the watch now; refused while one runs. */
  "radar.runNow": { input: z.strictObject({}), output: radarRun },
  "radar.saveSettings": { input: radarSettings, output: z.strictObject({ settings: radarSettings, changed: z.boolean() }) },
} as const;
export type RadarRunsView = z.output<(typeof radarRpcSchemas)["radar.runs"]["output"]>;
