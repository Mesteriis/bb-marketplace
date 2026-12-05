// Wire contracts of «Фискальный радар» R2: the two tools of the opportunity agents and the owner's radar.* RPC for
// opportunities and the questionnaire.
import { z } from "zod";
import { familyStatus } from "../irpf/family.ts";
import { radarLimits, radarRun } from "./contract.ts";
import { declineReason, declineScope, opportunity, opportunityProposal, opportunityVerdict, submittedOpportunity } from "./opportunity.ts";
import { questionnaire } from "./questionnaire.ts";

const day = z.iso.date();
const requestId = z.uuidv4();
const id = z.string().min(1).max(80);

export const opportunitiesTool = "ledger_radar_opportunities";
export const opportunityVerdictsTool = "ledger_radar_opportunity_verdicts";

/** The researcher's arguments as the provider sees them: one object; which fields go together is checked by the reader. */
export const opportunitiesArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  outcome: z.enum(["opportunities", "no_source_access"]).optional()
    .describe("opportunities (по умолчанию) — сдать пачку возможностей; no_source_access — только если у тебя нет инструментов веб-поиска или чтения страниц."),
  opportunities: submittedOpportunity.array().max(radarLimits.perCall)
    .describe(`Пачка возможностей (массив объектов, не строка), до ${radarLimits.perCall}; пустой массив — ничего не найдено. Обязательно при outcome opportunities.`).optional(),
  final: z.boolean().describe("true — последняя пачка прогона (логическое значение, не строка). Обязательно при outcome opportunities.").optional(),
  note: z.string().max(500).describe("При no_source_access: каких инструментов нет (не короче 20 знаков).").optional(),
});
export const opportunityVerdictsArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  outcome: z.enum(["verdicts", "no_source_access"]).optional()
    .describe("verdicts (по умолчанию) — сдать вердикты; no_source_access — только если у тебя нет инструментов веб-поиска или чтения страниц."),
  verdicts: opportunityVerdict.array().max(radarLimits.perRun)
    .describe("Вердикты (массив объектов, не строка), по каждому условию — conditions. Обязательно при outcome verdicts.").optional(),
  final: z.boolean().describe("true — последний вызов (логическое значение, не строка). Обязательно при outcome verdicts.").optional(),
  note: z.string().max(500).describe("При no_source_access: каких инструментов нет (не короче 20 знаков).").optional(),
});
export const opportunitiesToolSchema = z.toJSONSchema(opportunitiesArguments, { io: "input" }) as Record<string, unknown>;
export const opportunityVerdictsToolSchema = z.toJSONSchema(opportunityVerdictsArguments, { io: "input" }) as Record<string, unknown>;

const range = z.strictObject({ from: z.number(), to: z.number() });
/** A money range; `from: null` — below `to` (a loss). */
const money = z.strictObject({ from: z.number().nullable(), to: z.number() });
const person = z.strictObject({ age: range.nullable(), citizenship: z.enum(["eu", "non_eu"]).nullable(),
  residence: z.enum(["none", "eu_registration", "temporary", "long_term"]).nullable() });
/** The anonymized profile, as the agent and the owner see it. */
const yearIncome = z.strictObject({ year: z.int(), state: z.enum(["complete", "estimate"]),
  householdIncome: money.extend({ source: z.enum(["ledger", "owner"]) }).nullable(), irpfBase: money.nullable(), turnover: money.nullable(),
  missing: z.string().nullable(), foreign: z.enum(["none", "included", "incomplete", "excluded", "missing"]), ownerFigure: money.nullable(),
  discrepancy: z.boolean() });
export const agentProfileView = z.strictObject({
  year: z.int(), region: z.string().nullable(),
  province: z.strictObject({ code: z.string(), name: z.string() }).nullable(), municipalitySet: z.boolean(), municipality: z.string().nullable(),
  household: z.strictObject({ members: z.int(), married: z.boolean(), children: z.strictObject({ age: range }).array(), otherMembers: z.int(),
    familyQuestionnaire: z.boolean() }),
  income: z.strictObject({ previous: yearIncome, current: yearIncome }),
  owner: person.extend({ autonomo: z.boolean().nullable(), autonomoSince: z.int().nullable(), autonomoEndedIn: z.int().nullable(), irpfMethod: z.enum(["normal", "simplified"]).nullable(),
    vatRegime: z.enum(["general", "cash", "simplified", "group"]).nullable(), taxResidence: z.enum(["ES", "RU"]).nullable(),
    previousYear: z.strictObject({ year: z.int(), autonomo: z.boolean().nullable(), regime: z.enum(["ordinary", "article93"]),
      taxResidence: z.enum(["ES", "RU"]).nullable() }).nullable() }),
  spouse: person.nullable(),
  jointFiling: z.strictObject({ year: z.int(), available: z.boolean(), selected: z.enum(["individual", "joint"]) }).nullable(),
  housing: z.strictObject({ tenure: z.enum(["rent", "own", "other"]), contractYears: range.nullable(), monthlyRent: money.nullable() }).nullable(),
  studies: z.strictObject({ who: z.string(), institution: z.enum(["public", "private"]), region: z.string().nullable(), level: z.string(),
    since: z.string(), feeYear: money.nullable() }).array(),
  topics: z.string().array(),
});

const match = z.strictObject({ status: z.enum(["met", "unmet", "unknown"]), missing: z.string().nullable() });
const action = z.enum(["take", "dismiss", "snooze", "filed", "reopen"]);
export const opportunityView = z.strictObject({
  opportunity,
  place: z.enum(["queue", "in_progress", "missed", "decided"]),
  /** The conditions against the profile of today, one per condition, and the whole. */
  matches: match.array(), match: match.shape.status,
  actions: action.array(),
  /** The next window: the one the norm expects (`estimated` — read from last year), or a newer opportunity of the programme. */
  next: z.strictObject({ from: day, until: day.nullable(), estimated: z.boolean(), opportunityId: z.string().nullable() }).nullable(),
  /** R3: a missed window back in the queue before the expected next one: recheck the conditions. */
  recheck: z.boolean(),
  verdicts: z.strictObject({ proposalId: z.string(), state: opportunityProposal.shape.state, at: z.iso.datetime(), verdict: opportunityVerdict.nullable() }).array(),
});
export type OpportunityView = z.output<typeof opportunityView>;

const opportunityLists = z.strictObject({ queue: opportunityView.array(), inProgress: opportunityView.array(), missed: opportunityView.array(),
  decided: opportunityView.array() });
export type OpportunityLists = z.output<typeof opportunityLists>;

export const questionnaireView = z.strictObject({
  questionnaire, stored: z.boolean(),
  /** The family questionnaire of «IRPF» the profile reads (edited there). */
  family: familyStatus.nullable(),
  /** Monthly regular payments the rent may be read from. */
  payments: z.strictObject({ id: z.string(), title: z.string(), expectedMinor: z.string(), currency: z.string() }).array(),
  /** What the agent will see: the profile, and the researcher's whole task as it would go now. */
  profile: agentProfileView,
  task: z.string(),
});
export type QuestionnaireView = z.output<typeof questionnaireView>;

export const opportunityRpcSchemas = {
  /** The queue, in work, missed (a passed window, computed) and decided; nothing proposed. */
  "radar.opportunities": { input: z.strictObject({}), output: opportunityLists },
  "radar.opportunity": { input: z.strictObject({ id }), output: opportunityView },
  /** The owner's word; the same again changes nothing. `dismiss` needs a reason; its note stays in Ledger. */
  "radar.decideOpportunity": {
    input: z.strictObject({ id, decision: action, until: day.nullable(), reason: declineReason.nullable(), note: z.string().max(500).nullable(),
      /** For `dismiss`: this period or the programme at all. */
      scope: declineScope.nullable().default(null),
      /** For `filed`: the day it was filed, today by default. */
      filedOn: day.nullable().default(null) }),
    /** `warning` — filed after the window closed: taken, but said. */
    output: z.strictObject({ opportunity: opportunityView, changed: z.boolean(), warning: z.string().nullable() }),
  },
  /** A document of the checklist ticked or not, while in work. */
  "radar.checkDocument": {
    input: z.strictObject({ id, index: z.int().min(0).max(14), done: z.boolean() }),
    output: z.strictObject({ opportunity: opportunityView, changed: z.boolean() }),
  },
  "radar.questionnaire": { input: z.strictObject({}), output: questionnaireView },
  "radar.saveQuestionnaire": { input: questionnaire, output: z.strictObject({ questionnaire, changed: z.boolean() }) },
  /** Start the search of opportunities now; refused while one runs. */
  "radar.runOpportunities": { input: z.strictObject({}), output: radarRun },
} as const;
export type AgentProfileView = z.output<typeof agentProfileView>;
