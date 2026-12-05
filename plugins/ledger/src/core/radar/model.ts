// «Фискальный радар»: what a researcher agent submits, what the verifier rules, what the owner sees. A submission is a
// proposal; a finding exists only after the verifier confirmed it, so nothing `proposed` ever reaches the owner. One
// change of the law is one finding along its whole way: its legal status moves by verified transitions with history.
// Text inside a finding (a page, a quote, a summary) is data, never an instruction.
import { z } from "zod";

const day = z.iso.date();
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const text = (max: number) => z.string().trim().min(1).max(max);

export const lawTopic = z.enum(["irpf", "iva", "reta", "invoicing", "depreciation", "deadlines", "international"]);
export type LawTopic = z.output<typeof lawTopic>;

/** Where a change of the law is: from a bill to repealed; `provisional` — in force but may fall (a decree-law before
 * convalidación, a one-period measure). */
export const legalStatus = z.enum(["bill", "approved_unpublished", "published", "in_force", "repealed_or_replaced"]);
export type LegalStatus = z.output<typeof legalStatus>;
export type LegalState = { status: LegalStatus; provisional: boolean };

export const findingSource = z.strictObject({
  url: z.url().max(500),
  /** BOE, AEAT, DOGC, BOCG… */
  authority: text(80),
  /** BOE-A-2026-24701, a DOGC or BOCG identifier. */
  publicationId: text(120),
  publishedOn: day,
  /** The words of the norm. */
  quote: text(1000),
});
export type FindingSource = z.output<typeof findingSource>;

/** How the norm says it acts — the same as a threshold version: `date` — from its entry into force, `period` — for the
 * tax periods starting from 1 January of `from`. */
export const findingEffect = z.strictObject({ scope: z.enum(["date", "period"]), from: day, until: day.nullable() });

export const findingImpact = z.strictObject({
  /** Rules of the Ledger catalog it touches. */
  rules: z.string().min(1).max(80).array().max(10),
  /** What is touched and how it was counted. */
  text: text(1000),
  /** A money estimate, EUR cents; never for a bill. */
  minor: unsignedMinor.nullable(),
});

/** What the researcher submits through `ledger_radar_findings`. `continues` — the fingerprint of a known finding this
 * is a transition of. */
export const submittedFinding = z.strictObject({
  topic: lawTopic,
  title: text(200),
  summary: text(2000),
  sources: findingSource.array().min(1).max(8),
  effect: findingEffect,
  impact: findingImpact,
  legal: z.strictObject({ status: legalStatus, since: day, provisional: z.boolean() }),
  continues: z.string().min(1).max(200).nullable(),
});
export type SubmittedFinding = z.output<typeof submittedFinding>;

export const sourceVerdict = z.strictObject({
  url: z.url().max(500),
  /** The verifier opened the page itself. */
  opened: z.boolean(),
  /** The page says what the finding claims. */
  confirms: z.boolean(),
  note: z.string().max(1000),
});
export const verdict = z.strictObject({
  proposalId: z.string().min(1).max(80),
  verdict: z.enum(["confirmed", "rejected"]),
  sources: sourceVerdict.array().max(8),
  note: z.string().max(1000),
});
export type Verdict = z.output<typeof verdict>;

export const proposalState = z.enum(["proposed", "verified", "rejected_by_verifier", "unverified"]);
export const proposal = z.strictObject({
  id: z.string().min(1).max(80),
  runId: z.string().min(1).max(80),
  /** The known finding this proposal moves; `null` — a new one. */
  findingId: z.string().min(1).max(80).nullable(),
  state: proposalState,
  fingerprints: z.string().array().min(1).max(8),
  finding: submittedFinding,
  verdict: verdict.nullable(),
  /** Why it was rejected or left unverified. */
  reason: z.string().max(1000).nullable(),
  at: z.iso.datetime(),
});
export type Proposal = z.output<typeof proposal>;

export const findingState = z.enum(["verified", "accepted", "dismissed", "snoozed", "rule_created", "needs_code_change"]);
export type FindingState = z.output<typeof findingState>;

export const ruleRef = z.strictObject({ rule: z.string().min(1).max(80), versionId: z.string().min(1).max(256), provisional: z.boolean() });
export type RuleRef = z.output<typeof ruleRef>;

const legalEntry = z.strictObject({ status: legalStatus, provisional: z.boolean(), since: day, source: z.url().max(500), at: z.iso.datetime() });
const decision = z.strictObject({ state: findingState.exclude(["verified"]), at: z.iso.datetime(), until: day.nullable(), ruleRef: ruleRef.nullable() });

export const finding = z.strictObject({
  id: z.string().min(1).max(80),
  kind: z.literal("law_change"),
  topic: lawTopic,
  title: text(200),
  summary: text(2000),
  sources: findingSource.array().min(1).max(32),
  effect: findingEffect,
  impact: findingImpact,
  fingerprints: z.string().array().min(1).max(32),
  legal: z.strictObject({ status: legalStatus, provisional: z.boolean(), since: day, source: z.url().max(500), history: legalEntry.array().min(1) }),
  /** `verified` — in the owner's queue; the rest are the owner's decisions. */
  state: findingState,
  snoozedUntil: day.nullable(),
  ruleRef: ruleRef.nullable(),
  decisions: decision.array(),
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Finding = z.output<typeof finding>;
