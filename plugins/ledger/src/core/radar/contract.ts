// Wire contracts of «Фискальный радар»: the agents' two tools, the runs, the settings and the owner's radar.* RPC.
import { z } from "zod";
import { rulePreview } from "../irpf/contract.ts";
import { lowValueRuleWire } from "../irpf/low-value.ts";
import { finding, legalStatus, proposalState, submittedFinding, verdict } from "./model.ts";
import { domainPattern, keptOwnerDomains } from "./sources.ts";

const day = z.iso.date();
const requestId = z.uuidv4();

export const findingsTool = "ledger_radar_findings";
export const verdictsTool = "ledger_radar_verdicts";
/** At most per call and per run: a batch never floods the owner or the verifier. */
export const radarLimits = { perCall: 20, perRun: 50 } as const;

/** The arguments of the researcher's tool as the provider sees them: one object (BB's Claude Code provider sends a
 * non-object root as an empty schema). Which fields go together is checked by `readFindingsArguments`, not here. */
export const findingsArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  outcome: z.enum(["findings", "no_source_access"]).optional()
    .describe("findings (по умолчанию) — сдать пачку находок; no_source_access — только если у тебя нет инструментов веб-поиска или чтения страниц."),
  findings: submittedFinding.array().max(radarLimits.perCall)
    .describe(`Пачка находок (массив объектов, не строка), до ${radarLimits.perCall}; пустой массив — изменений нет. Обязательно при outcome findings.`).optional(),
  final: z.boolean().describe("true — последняя пачка прогона (логическое значение, не строка). Обязательно при outcome findings.").optional(),
  note: z.string().max(500).describe("При no_source_access: каких инструментов нет (не короче 20 знаков).").optional(),
});
/** The arguments of the verifier's tool, in the same shape. */
export const verdictsArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  outcome: z.enum(["verdicts", "no_source_access"]).optional()
    .describe("verdicts (по умолчанию) — сдать вердикты; no_source_access — только если у тебя нет инструментов веб-поиска или чтения страниц."),
  verdicts: verdict.array().max(radarLimits.perRun)
    .describe("Вердикты (массив объектов, не строка). Обязательно при outcome verdicts.").optional(),
  final: z.boolean().describe("true — последний вызов (логическое значение, не строка). Обязательно при outcome verdicts.").optional(),
  note: z.string().max(500).describe("При no_source_access: каких инструментов нет (не короче 20 знаков).").optional(),
});
/** The JSON Schemas the tools are registered with: the handler reads the arguments itself, with errors an agent can act on. */
export const findingsToolSchema = z.toJSONSchema(findingsArguments, { io: "input" }) as Record<string, unknown>;
export const verdictsToolSchema = z.toJSONSchema(verdictsArguments, { io: "input" }) as Record<string, unknown>;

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
  /** Domains the owner added to the official ones. */
  /** Checked as the screen checks them: a bare, normalized name, not a public suffix, not within a built-in one, once each. */
  domains: z.string().regex(domainPattern).array().max(20)
    .refine(list => keptOwnerDomains(list).length === list.length, { message: "Свой домен не прошёл проверку: только имя домена организации, без повторов." }),
  /** The weekly search of opportunities (R2): its own day and hour in Madrid. */
  opportunityWeekday: z.int().min(1).max(7),
  opportunityHour: z.int().min(0).max(23),
  /** An opportunity whose window closes within this many days is pushed. */
  opportunityUrgentDays: z.int().min(0).max(90),
  /** …or whose window opens within this many days. */
  opportunityOpeningDays: z.int().min(0).max(30),
  /** The main chat of the radar: every run's threads are its subthreads; it holds only the current summary. Set by Ledger
   * (a saved form never changes it). */
  mainThreadId: z.string().min(1).max(256).nullable(),
  /** Archive a run's subthreads this many days after it finished; `null` — keep them (the default). */
  archiveAfterDays: z.int().min(1).max(365).nullable(),
  /** Write a short record of every finished run into the main chat's timeline; off by default — the owner reads the
   * outcome in Ledger. */
  announceRuns: z.boolean(),
  /** Show the radar's threads (the main chat and the runs' subthreads) in BB's thread list; off by default — they are
   * spawned hidden and open from Ledger. */
  showThreads: z.boolean(),
});
export type RadarSettings = z.output<typeof radarSettings>;
export const defaultRadarSettings: RadarSettings = { projectId: null, providerId: "claude-code", researcherModel: "claude-sonnet-5-5",
  verifierModel: "claude-opus-5-5", weekday: 1, hour: 7, urgentDays: 21, requestTtlMinutes: 120, domains: [],
  opportunityWeekday: 4, opportunityHour: 7, opportunityUrgentDays: 21, opportunityOpeningDays: 7, mainThreadId: null, archiveAfterDays: null, announceRuns: false,
  showThreads: false };

/** `not_configured` — the schedule came, but no BB project is chosen for the agents' threads. */
/** `skipped` — the schedule came while another run was going. */
export const runStatus = z.enum(["researching", "verifying", "done", "no_result", "no_source_access", "failed", "expired", "not_configured", "skipped"]);
export type RunStatus = z.output<typeof runStatus>;
const agentRequest = z.strictObject({
  requestId, projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256).nullable(), model: z.string(),
  expiresAt: z.iso.datetime(), closed: z.boolean(),
  /** Refused calls of the agent's tool, apart from refused findings: all of them, the run of them since the last accepted
   * call, and the first reasons (at most 20 per request, the rest is the count). */
  refusals: z.strictObject({ total: z.int().nonnegative(), streak: z.int().nonnegative(), reasons: z.string().max(1000).array().max(20) })
    .default({ total: 0, streak: 0, reasons: [] }),
});
/** Refused calls in a row after which the request closes and the run fails. */
export const maxRefusalStreak = 20;
export type AgentRequest = z.output<typeof agentRequest>;
/** `watch` — changes of the law (R1); `opportunity` — the search of opportunities (R2). Runs stored before R2 are watches. */
export const runKind = z.enum(["watch", "opportunity"]);
export type RunKind = z.output<typeof runKind>;
export const radarRun = z.strictObject({
  id: z.uuidv4(),
  kind: runKind.default("watch"),
  trigger: z.enum(["schedule", "manual"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  status: runStatus,
  /** `null` — the run never started an agent (not configured). */
  researcher: agentRequest.nullable(),
  verifier: agentRequest.nullable(),
  counts: z.strictObject({ proposed: z.int().nonnegative(), verified: z.int().nonnegative(), rejected: z.int().nonnegative(),
    duplicates: z.int().nonnegative(), droppedSources: z.int().nonnegative(), pushed: z.int().nonnegative() }),
  /** Refused by the tool, with the reason. */
  rejections: z.strictObject({ title: z.string(), reason: z.string() }).array().max(100),
  notes: z.string().max(500).array().max(20),
  /** Its subthreads were archived by the radar's setting. */
  archived: z.boolean().default(false),
  /** Archiving attempts that BB refused (a definite refusal; a failure of the moment is not counted). */
  archiveTries: z.int().nonnegative().optional(),
  /** After `archiveTryLimit` refusals the radar stopped asking: the threads are not archived (said in its journal). */
  archiveGaveUp: z.literal(true).optional(),
  /** A failure of the moment was said in the journal once; the next runs ask again without a new entry. */
  archiveDelayed: z.literal(true).optional(),
  /** Its record went into the main chat (or was not due); runs stored before it read as written, so no reload writes again. */
  announced: z.boolean().default(true),
});
export type RadarRun = z.output<typeof radarRun>;

const action = z.enum(["acknowledge", "assess_impact", "create_rule_version", "finalize_rule_version", "end_rule_version", "needs_code_change",
  "dismiss", "snooze"]);
export const findingView = z.strictObject({
  finding, queued: z.boolean(), state: finding.shape.state, mode: z.string(), moneyShown: z.boolean(), actions: action.array(),
  path: z.enum(["versioned", "code", "info"]), rule: z.string().nullable(), legalText: z.string(),
  /** The finding's versions as the thresholds hold them now: `removed` — the owner removed it in «IRPF». */
  versions: z.strictObject({ versionId: z.string(), role: z.enum(["created", "provisional", "final"]),
    state: z.enum(["active", "ended", "removed"]), at: z.iso.datetime(), until: day.nullable(),
    unitLimitMinor: z.string().nullable(), annualCapMinor: z.string().nullable(), priority: z.int().nullable() }).array(),
  verdicts: z.strictObject({ proposalId: z.string(), state: proposalState, legal: legalStatus, at: z.iso.datetime(), verdict: verdict.nullable() }).array(),
});
export type FindingView = z.output<typeof findingView>;

const catalogRow = z.strictObject({ id: z.string(), module: z.string(), quantity: z.string(), value: z.string(),
  sources: z.strictObject({ label: z.string(), url: z.string() }).array(), reviewedOn: day.nullable(), path: z.enum(["versioned", "code", "info"]) });
/** `legal: null` — a proposal of an opportunity (R2). */
const proposalRow = z.strictObject({ id: z.string(), title: z.string(), state: proposalState, legal: legalStatus.nullable(), reason: z.string().nullable() });
export const runView = radarRun.extend({ proposals: proposalRow.array() });

const id = z.string().min(1).max(80);
const window = z.strictObject({ from: day.nullable(), until: day.nullable() });
const radarHeaderView = z.strictObject({
  runs: z.strictObject({ kind: runKind, startedAt: z.iso.datetime(), status: runStatus, verified: z.int(), threads: z.string().array() }).array(),
  laws: z.strictObject({ id: z.string(), title: z.string(), legal: z.string(), from: day }).array(),
  opportunities: z.strictObject({ id: z.string(), title: z.string(), place: z.enum(["queue", "in_progress"]), window,
    match: z.enum(["met", "unmet", "unknown"]) }).array(),
  provisional: z.strictObject({ id: z.string(), title: z.string(), since: day }).array(),
  deadlines: z.strictObject({ on: day, what: z.enum(["effect", "filing"]), id: z.string(), title: z.string() }).array(),
  missed: z.strictObject({ id: z.string(), title: z.string(), window, next: z.strictObject({ from: day, until: day.nullable() }).nullable() }).array(),
});
export type RadarHeaderView = z.output<typeof radarHeaderView>;
export const radarRpcSchemas = {
  /** The owner's queue (verified, returned, snoozed past their day) and the decided findings; nothing proposed. */
  "radar.findings": { input: z.strictObject({}), output: z.strictObject({ queue: findingView.array(), decided: findingView.array() }) },
  "radar.finding": { input: z.strictObject({ id }), output: findingView },
  /** The owner's decision; the same decision again changes nothing. */
  "radar.decide": {
    input: z.strictObject({ id, decision: z.enum(["acknowledge", "dismiss", "snooze", "needs_code_change"]), until: day.nullable() }),
    output: z.strictObject({ finding: findingView, changed: z.boolean() }),
  },
  /** The preview of a threshold version from a finding (published: impact only; in force: before saving). `confirmation`
   * is valid while the finding and the thresholds stay as previewed. */
  "radar.previewRule": { input: z.strictObject({ id, rule: lowValueRuleWire }), output: rulePreview.extend({ confirmation: z.hash("sha256") }) },
  /** The owner's version from a finding in force (temporary, or final after convalidación), only with the preview's
   * confirmation; a repeat creates no second version. */
  "radar.saveRule": {
    input: z.strictObject({ id, rule: lowValueRuleWire, confirmation: z.hash("sha256") }),
    output: z.strictObject({ finding: findingView, versionId: z.string(), changed: z.boolean() }),
  },
  /** What ending the finding's versions on `until` changes (a repealed norm). */
  "radar.previewEnd": {
    input: z.strictObject({ id, until: day }),
    output: z.strictObject({ ok: z.boolean(), reason: z.string().nullable(), text: z.string(), versions: z.string().array(),
      confirmation: z.hash("sha256") }),
  },
  /** Ends the finding's versions on `until`, only with the preview's confirmation; the same end again changes nothing. */
  "radar.endRule": {
    input: z.strictObject({ id, until: day, confirmation: z.hash("sha256") }),
    output: z.strictObject({ finding: findingView, changed: z.boolean() }),
  },
  "radar.runs": {
    input: z.strictObject({}),
    output: z.strictObject({ runs: runView.array(), active: z.boolean(),
      /** A search of opportunities is running (R2). */
      opportunityActive: z.boolean(), settings: radarSettings, domains: z.string().array(),
      catalog: catalogRow.array(),
      /** BB projects to choose from for the agents' threads; empty when BB does not answer. */
      projects: z.strictObject({ id: z.string(), name: z.string() }).array() }),
  },
  /** Opens a radar thread (the main chat or a run's subthread) in BB. */
  "radar.openThread": { input: z.strictObject({ threadId: z.string().min(1).max(256) }), output: z.strictObject({ ok: z.boolean() }) },
  /** The radar's current state for Ledger's own screens («Фискальный радар», «Обзор»): the header row's data. */
  "radar.summary": { input: z.strictObject({}), output: z.strictObject({ today: day, header: radarHeaderView }) },
  /** The main chat's header row: the radar's current state, or `main: false` for any other thread. */
  "radar.header": { input: z.strictObject({ threadId: z.string().min(1).max(256) }), output: z.discriminatedUnion("main", [
    z.strictObject({ main: z.literal(false) }),
    z.strictObject({ main: z.literal(true), today: day, header: radarHeaderView }),
  ]) },
  /** Creates the main chat now (or confirms the live one). */
  "radar.mainThread": { input: z.strictObject({}), output: z.strictObject({ threadId: z.string(), created: z.boolean() }) },
  /** Start the watch now; refused while one runs. */
  "radar.runNow": { input: z.strictObject({}), output: radarRun },
  /** `visibility` — «show the threads» changed: how many existing radar threads took it and how many BB refused. */
  "radar.saveSettings": { input: radarSettings, output: z.strictObject({ settings: radarSettings, changed: z.boolean(),
    visibility: z.strictObject({ updated: z.int().nonnegative(), failed: z.int().nonnegative() }).nullable() }) },
} as const;
export type RadarRunsView = z.output<(typeof radarRpcSchemas)["radar.runs"]["output"]>;
