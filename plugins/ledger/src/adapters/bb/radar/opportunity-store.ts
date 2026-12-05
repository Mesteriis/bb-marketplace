// Persistence of the opportunities (R2): opportunities and their proposals are rewritten whole (their history lives
// inside them and in the radar's journal), the owner's questionnaire is one record; nothing is ever deleted.
import { opportunity, opportunityProposal, type Opportunity, type OpportunityProposal } from "../../../core/radar/opportunity.ts";
import { questionnaire, readQuestionnaire, type Questionnaire } from "../../../core/radar/questionnaire.ts";
import type { ImportDatabase } from "../import.ts";
import { radarOpportunitiesTable, radarOpportunityProposalsTable, radarQuestionnaireTable, radarTablesDdl } from "./schema.ts";

function parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T | null {
  try {
    const result = schema.safeParse(JSON.parse(String(body)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function openOpportunityStore(db: ImportDatabase) {
  db.exec(radarTablesDdl);
  return {
    /** Newest first. */
    opportunities(): Opportunity[] {
      return db.prepare(`SELECT body FROM ${radarOpportunitiesTable} ORDER BY at DESC, rowid DESC`).all().flatMap(row => parsed(opportunity, row.body) ?? []);
    },
    opportunity(id: string): Opportunity | null {
      const row = db.prepare(`SELECT body FROM ${radarOpportunitiesTable} WHERE id=?`).get(id);
      return row ? parsed(opportunity, row.body) : null;
    },
    putOpportunity(value: Opportunity) {
      db.prepare(`INSERT INTO ${radarOpportunitiesTable} (id, body, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
        .run(value.id, JSON.stringify(opportunity.parse(value)), value.createdAt);
    },
    proposals(runId?: string): OpportunityProposal[] {
      const rows = runId === undefined ? db.prepare(`SELECT body FROM ${radarOpportunityProposalsTable} ORDER BY at, rowid`).all()
        : db.prepare(`SELECT body FROM ${radarOpportunityProposalsTable} WHERE run_id=? ORDER BY at, rowid`).all(runId);
      return rows.flatMap(row => parsed(opportunityProposal, row.body) ?? []);
    },
    putProposal(value: OpportunityProposal) {
      db.prepare(`INSERT INTO ${radarOpportunityProposalsTable} (id, run_id, body, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body`).run(value.id, value.runId, JSON.stringify(opportunityProposal.parse(value)), value.at);
    },
    questionnaire(): Questionnaire | null {
      const row = db.prepare(`SELECT body FROM ${radarQuestionnaireTable} WHERE id=1`).get();
      if (!row) return null;
      try {
        return readQuestionnaire(JSON.parse(String(row.body)));
      } catch {
        return null;
      }
    },
    /** `false` — the same questionnaire was stored already. */
    saveQuestionnaire(value: Questionnaire, at: string) {
      const body = JSON.stringify(questionnaire.parse(value));
      if (db.prepare(`SELECT body FROM ${radarQuestionnaireTable} WHERE id=1`).get()?.body === body) return false;
      db.prepare(`INSERT INTO ${radarQuestionnaireTable} (id, body, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`)
        .run(body, at);
      return true;
    },
  };
}

export type OpportunityStore = ReturnType<typeof openOpportunityStore>;
