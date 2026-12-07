// Persistence of «Юридическая оценка договора». Runs are rewritten whole; an assessment is a version and is never
// rewritten (only the moment the owner opened it is set beside it); verdicts and the owner's decisions are kept per item.
import {
  defaultReviewSettings, reviewProfile, reviewRun, reviewSettings, storedAssessment, storedReviewSettings, storedDecision, storedVerdict,
  type ReviewProfile, type ReviewRun, type ReviewSettings, type StoredAssessment, type StoredDecision, type StoredVerdict,
} from "../../../core/contract-review/contract.ts";
import type { MaskLabels } from "../../../core/contract-review/masking.ts";
import type { ImportDatabase } from "../import.ts";
import {
  contractReviewTablesDdl, reviewAssessmentsTable, reviewDecisionsTable, reviewJournalTable, reviewProfilesTable, reviewRunsTable,
  reviewSettingsTable, reviewTextsTable, reviewVerdictsTable,
} from "./schema.ts";

function parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T | null {
  try {
    const result = schema.safeParse(JSON.parse(String(body)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const activeStatuses: ReadonlySet<ReviewRun["status"]> = new Set(["queued", "assessing", "reviewing"]);
const active = [...activeStatuses].map(status => `'${status}'`).join(", ");

export function openContractReviewStore(db: ImportDatabase) {
  db.exec(contractReviewTablesDdl);
  const now = () => new Date().toISOString();
  return {
    settings(): ReviewSettings {
      const row = db.prepare(`SELECT body FROM ${reviewSettingsTable} WHERE id=1`).get();
      return row ? parsed(storedReviewSettings, row.body) ?? defaultReviewSettings : defaultReviewSettings;
    },
    saveSettings(value: ReviewSettings) {
      const body = JSON.stringify(reviewSettings.parse(value));
      if (db.prepare(`SELECT body FROM ${reviewSettingsTable} WHERE id=1`).get()?.body === body) return false;
      db.prepare(`INSERT INTO ${reviewSettingsTable} (id, body, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`)
        .run(body, now());
      return true;
    },
    profile(contractId: string): ReviewProfile | null {
      const row = db.prepare(`SELECT body FROM ${reviewProfilesTable} WHERE contract_id=?`).get(contractId);
      return row ? parsed(reviewProfile, row.body) : null;
    },
    saveProfile(contractId: string, value: ReviewProfile) {
      const body = JSON.stringify(reviewProfile.parse(value));
      if (db.prepare(`SELECT body FROM ${reviewProfilesTable} WHERE contract_id=?`).get(contractId)?.body === body) return false;
      db.prepare(`INSERT INTO ${reviewProfilesTable} (contract_id, body, at) VALUES (?, ?, ?)
        ON CONFLICT(contract_id) DO UPDATE SET body=excluded.body, at=excluded.at`).run(contractId, body, now());
      return true;
    },
    text(sha256: string): { masked: string; labels: MaskLabels } | null {
      const row = db.prepare(`SELECT masked, labels FROM ${reviewTextsTable} WHERE sha256=?`).get(sha256);
      if (!row) return null;
      try {
        return { masked: String(row.masked), labels: JSON.parse(String(row.labels)) as MaskLabels };
      } catch {
        return null;
      }
    },
    putText(sha256: string, masked: string, labels: MaskLabels) {
      db.prepare(`INSERT INTO ${reviewTextsTable} (sha256, masked, labels, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET masked=excluded.masked, labels=excluded.labels`).run(sha256, masked, JSON.stringify(labels), now());
    },
    runs(contractId: string, limit = 20): ReviewRun[] {
      return db.prepare(`SELECT body FROM ${reviewRunsTable} WHERE contract_id=? ORDER BY queued_at DESC, rowid DESC LIMIT ?`).all(contractId, limit)
        .flatMap(row => parsed(reviewRun, row.body) ?? []);
    },
    run(id: string): ReviewRun | null {
      const row = db.prepare(`SELECT body FROM ${reviewRunsTable} WHERE id=?`).get(id);
      return row ? parsed(reviewRun, row.body) : null;
    },
    /** Runs not finished, oldest first: the queue and the one at work. */
    open(): ReviewRun[] {
      return db.prepare(`SELECT body FROM ${reviewRunsTable} WHERE json_extract(body, '$.status') IN (${active}) ORDER BY queued_at, rowid`).all()
        .flatMap(row => parsed(reviewRun, row.body) ?? []);
    },
    /** The latest run over one file of one contract. */
    lastOfFile(contractId: string, sha256: string): ReviewRun | null {
      const row = db.prepare(`SELECT body FROM ${reviewRunsTable} WHERE contract_id=? AND sha256=? ORDER BY queued_at DESC, rowid DESC LIMIT 1`)
        .get(contractId, sha256);
      return row ? parsed(reviewRun, row.body) : null;
    },
    putRun(value: ReviewRun) {
      db.prepare(`INSERT INTO ${reviewRunsTable} (id, contract_id, sha256, queued_at, body) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body`).run(value.id, value.contractId, value.sha256, value.queuedAt, JSON.stringify(reviewRun.parse(value)));
    },
    assessments(contractId: string): (StoredAssessment & { seenAt: string | null })[] {
      return db.prepare(`SELECT body, seen_at FROM ${reviewAssessmentsTable} WHERE contract_id=? ORDER BY version DESC`).all(contractId)
        .flatMap(row => {
          const value = parsed(storedAssessment, row.body);
          return value ? [{ ...value, seenAt: row.seen_at === null ? null : String(row.seen_at) }] : [];
        });
    },
    assessment(id: string): (StoredAssessment & { seenAt: string | null }) | null {
      const row = db.prepare(`SELECT body, seen_at FROM ${reviewAssessmentsTable} WHERE id=?`).get(id);
      const value = row ? parsed(storedAssessment, row.body) : null;
      return value && row ? { ...value, seenAt: row.seen_at === null ? null : String(row.seen_at) } : null;
    },
    nextVersion(contractId: string) {
      return Number(db.prepare(`SELECT coalesce(max(version), 0) AS version FROM ${reviewAssessmentsTable} WHERE contract_id=?`).get(contractId)?.version ?? 0) + 1;
    },
    putAssessment(value: StoredAssessment) {
      db.prepare(`INSERT INTO ${reviewAssessmentsTable} (id, contract_id, version, created_at, seen_at, body) VALUES (?, ?, ?, ?, NULL, ?)`)
        .run(value.id, value.contractId, value.version, value.createdAt, JSON.stringify(storedAssessment.parse(value)));
    },
    markSeen(id: string) {
      if (db.prepare(`SELECT 1 FROM ${reviewAssessmentsTable} WHERE id=? AND seen_at IS NULL`).get(id) === undefined) return false;
      db.prepare(`UPDATE ${reviewAssessmentsTable} SET seen_at=? WHERE id=?`).run(now(), id);
      return true;
    },
    /** The latest assessment of every contract that the owner has not opened. */
    unseen(): { contractId: string; version: number; createdAt: string }[] {
      return db.prepare(`SELECT a.contract_id, a.version, a.created_at FROM ${reviewAssessmentsTable} a
        WHERE a.seen_at IS NULL AND json_extract(a.body, '$.notAccepted') IS NULL
          AND a.version = (SELECT max(version) FROM ${reviewAssessmentsTable} b WHERE b.contract_id = a.contract_id
            AND json_extract(b.body, '$.notAccepted') IS NULL)
        ORDER BY a.created_at DESC`).all()
        .map(row => ({ contractId: String(row.contract_id), version: Number(row.version), createdAt: String(row.created_at) }));
    },
    verdicts(assessmentId: string): StoredVerdict[] {
      return db.prepare(`SELECT body FROM ${reviewVerdictsTable} WHERE assessment_id=? ORDER BY rowid`).all(assessmentId)
        .flatMap(row => parsed(storedVerdict, row.body) ?? []);
    },
    putVerdict(assessmentId: string, value: StoredVerdict) {
      db.prepare(`INSERT INTO ${reviewVerdictsTable} (assessment_id, item_id, body) VALUES (?, ?, ?)
        ON CONFLICT(assessment_id, item_id) DO UPDATE SET body=excluded.body`).run(assessmentId, value.itemId, JSON.stringify(storedVerdict.parse(value)));
    },
    decisions(assessmentId: string): StoredDecision[] {
      return db.prepare(`SELECT body FROM ${reviewDecisionsTable} WHERE assessment_id=? ORDER BY rowid`).all(assessmentId)
        .flatMap(row => parsed(storedDecision, row.body) ?? []);
    },
    putDecision(assessmentId: string, value: StoredDecision) {
      db.prepare(`INSERT INTO ${reviewDecisionsTable} (assessment_id, item_id, body) VALUES (?, ?, ?)
        ON CONFLICT(assessment_id, item_id) DO UPDATE SET body=excluded.body`).run(assessmentId, value.itemId, JSON.stringify(storedDecision.parse(value)));
    },
    /** Actions with identifiers and counts only. */
    record(actor: string, action: string, detail: Record<string, string | number | boolean | null>) {
      db.prepare(`INSERT INTO ${reviewJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actor, now(), action, JSON.stringify(detail));
    },
    journal(): { action: string; detail: unknown }[] {
      return db.prepare(`SELECT action, detail FROM ${reviewJournalTable} ORDER BY sequence`).all()
        .map(row => ({ action: String(row.action), detail: JSON.parse(String(row.detail)) as unknown }));
    },
  };
}

export type ContractReviewStore = ReturnType<typeof openContractReviewStore>;
