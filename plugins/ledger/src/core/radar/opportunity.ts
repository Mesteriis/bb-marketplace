// «Фискальный радар» R2: an opportunity — a lawful deduction, a subsidy, a scholarship, a support programme or a relief
// on contributions — with conditions Ledger matches against the owner's anonymized profile, a benefit estimate, a filing
// window and the documents. As with changes of the law, a submission is a proposal and an opportunity exists only after
// the verifier confirmed the norm and every condition at the first source. Ledger never files or applies anything.
import { z } from "zod";
import { findingSource, sourceVerdict } from "./model.ts";

const day = z.iso.date();
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.string().min(1).max(80);

export const opportunityKind = z.enum(["deduction_state", "deduction_regional", "subsidy", "scholarship", "support_program", "contribution_relief"]);
export type OpportunityKind = z.output<typeof opportunityKind>;
export const opportunityTopic = z.enum(["deduction", "subsidy", "housing", "family", "education", "autonomo", "eu"]);
export type OpportunityTopic = z.output<typeof opportunityTopic>;

/** The fact of the profile a condition is checked against; `other` — one the profile does not know. */
export const conditionFact = z.enum(["household_income", "age", "region", "municipality", "housing", "rent_contract_year", "rent_monthly",
  "study_institution", "study_level", "citizenship", "legal_residence", "autonomo", "joint_filing", "irpf_base", "turnover", "children", "other"]);
export type ConditionFact = z.output<typeof conditionFact>;

export const condition = z.strictObject({
  /** The condition in words, as the norm says it. */
  text: text(300),
  fact: conditionFact,
  op: z.enum(["lte", "gte", "eq"]),
  /** Euro cents, years, a CCAA code or a word of the fact (see the task). */
  value: text(80),
  /** Whose fact: the owner, the spouse, whoever studies; `null` — the household. */
  who: z.enum(["owner", "spouse", "student"]).nullable(),
  /** For `household_income`: the size of the household the threshold is given for. */
  members: z.int().min(1).max(20).nullable(),
  /** For `study_institution`: the CCAA of the university. */
  region: z.string().min(2).max(2).nullable(),
  /** For `household_income`, `irpf_base`, `turnover`: the year of income the threshold looks at (a scholarship of 2026/2027
   * usually at 2025); `null` — not said, the condition cannot be checked. */
  incomeYear: z.int().min(2000).max(2100).nullable().default(null),
});
export type Condition = z.output<typeof condition>;

const window = z.strictObject({ from: day.nullable(), until: day.nullable() });

/** What the researcher submits through `ledger_radar_opportunities`. */
export const submittedOpportunity = z.strictObject({
  kind: opportunityKind,
  topic: opportunityTopic,
  title: text(200),
  summary: text(2000),
  beneficiary: z.enum(["owner", "spouse", "family"]),
  /** The name of the programme: with `period` it identifies one opportunity. */
  program: text(160),
  /** A year (`2026`) or an academic year (`2026/2027`). */
  period: z.string().regex(/^\d{4}(\/\d{4})?$/u),
  conditions: condition.array().min(1).max(20),
  /** A money estimate in EUR cents and how it was counted; `minor: null` — not estimated. */
  benefit: z.strictObject({ minor: unsignedMinor.nullable(), text: text(500) }),
  /** The filing window; an open end is `null`. */
  window,
  /** The next window expected: announced dates, or the months of last year's window with `estimated: true`. Required when
   * this period's window has already closed (R3). */
  nextWindow: z.strictObject({ from: day, until: day.nullable(),
    /** Read from last year's window, not announced: «usually September–October». */
    estimated: z.boolean().default(false) }).nullable(),
  documents: text(200).array().max(15),
  /** Where to file, on an allowed domain; `null` — not known. */
  applyUrl: z.url().max(500).nullable(),
  sources: findingSource.array().min(1).max(8),
  /** The fingerprint of an earlier opportunity of the same programme (a new window), or `null`. */
  continues: z.string().min(1).max(200).nullable(),
});
export type SubmittedOpportunity = z.output<typeof submittedOpportunity>;

/** The most conditions of one opportunity: every condition of the norm, the formal ones too. */
export const maxConditions = 20;
export const conditionVerdict = z.strictObject({ index: z.int().min(0).max(maxConditions - 1), confirms: z.boolean(), note: z.string().max(500) });
export const opportunityVerdict = z.strictObject({
  proposalId: id,
  verdict: z.enum(["confirmed", "rejected"]),
  sources: sourceVerdict.array().max(8),
  /** One per condition of the proposal, by its index. */
  conditions: conditionVerdict.array().max(maxConditions),
  /** R3: whether the proposal lists every condition of the norm, the formal ones too (documents, registration, a deposit,
   * thresholds, incompatibility with other reliefs); optional for older verdicts. */
  conditionsComplete: z.boolean().optional(),
  /** With `conditionsComplete: false`: the conditions left out, as the source says them. */
  missingConditions: z.string().trim().min(1).max(300).array().max(maxConditions).optional(),
  /** R3: the next window is announced — the link of the announcement's publication, on an allowed domain. Without it the
   * window is shown as an estimate «по прошлому году». */
  nextWindowAnnounced: z.strictObject({ url: z.url().max(500) }).optional(),
  note: z.string().max(1000),
});
export type OpportunityVerdict = z.output<typeof opportunityVerdict>;

export const opportunityProposal = z.strictObject({
  id, runId: id,
  /** The opportunity of an earlier period of the same programme. */
  previous: id.nullable(),
  /** The opportunity it became once verified. */
  opportunityId: id.nullable(),
  state: z.enum(["proposed", "verified", "rejected_by_verifier", "unverified"]),
  fingerprints: z.string().array().min(1).max(8),
  programKey: z.string().min(1).max(160),
  opportunity: submittedOpportunity,
  verdict: opportunityVerdict.nullable(),
  reason: z.string().max(1000).nullable(),
  at: z.iso.datetime(),
});
export type OpportunityProposal = z.output<typeof opportunityProposal>;

/** Why it does not fit — a closed list: only its label goes to the next run, never the owner's note. */
export const declineReason = z.enum(["not_eligible", "already_received", "not_interested", "too_small", "too_complex", "other"]);
export type DeclineReason = z.output<typeof declineReason>;
export const declineLabels: Record<DeclineReason, string> = { not_eligible: "не подхожу по условиям", already_received: "уже получаю",
  not_interested: "не интересно", too_small: "выгода мала", too_complex: "сложно оформить", other: "другое" };

export const declineScope = z.enum(["this_time", "forever"]);
export type DeclineScope = z.output<typeof declineScope>;
export const declineScopeLabels: Record<DeclineScope, string> = { this_time: "в этот раз", forever: "в принципе" };

export const opportunityState = z.enum(["verified", "in_progress", "dismissed", "snoozed", "filed"]);
export type OpportunityState = z.output<typeof opportunityState>;

export const opportunity = submittedOpportunity.omit({ continues: true }).extend({
  id,
  programKey: z.string().min(1).max(160),
  fingerprints: z.string().array().min(1).max(8),
  previous: id.nullable(),
  /** `verified` — in the owner's queue; the rest are the owner's decisions. «Missed» is read, never stored. */
  state: opportunityState,
  snoozedUntil: day.nullable(),
  /** `scope`: `this_time` — this period does not fit; `forever` — the programme does not fit at all (its new periods stay out). */
  dismissal: z.strictObject({ reason: declineReason, scope: declineScope.default("this_time"), note: z.string().max(500) }).nullable(),
  /** The day the owner filed it (also after the window closed). */
  filedOn: day.nullable().default(null),
  /** R3: the period and window it was filed for — the expected next ones when filed during a recheck. */
  filedFor: z.strictObject({ period: z.string().regex(/^\d{4}(\/\d{4})?$/u), window }).nullable().default(null),
  /** R3: the verifier's link to the announcement of the next window; `null` — an estimate «по прошлому году». */
  nextWindowSource: z.string().max(500).nullable().default(null),
  /** R3: conditions of the norm the verifier said the proposal left out; empty — complete or not said. */
  missingConditions: z.string().max(300).array().max(20).default([]),
  /** The documents ticked off while in work, one per document. */
  checklist: z.boolean().array().max(15),
  /** The urgent push already sent, for this window. */
  pushed: window.nullable(),
  decisions: z.strictObject({ state: opportunityState, at: z.iso.datetime(), until: day.nullable(), reason: declineReason.nullable() }).array(),
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Opportunity = z.output<typeof opportunity>;
