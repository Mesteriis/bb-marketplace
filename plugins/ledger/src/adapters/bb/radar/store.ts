// Persistence of «Фискальный радар»: findings and proposals are rewritten whole (their history lives inside them and
// in the journal), runs keep their own record, nothing is ever deleted.
import { defaultRadarSettings, radarRun, radarSettings, type RadarRun, type RadarSettings, type RunKind } from "../../../core/radar/contract.ts";
import { finding, proposal, type Finding, type Proposal } from "../../../core/radar/model.ts";
import type { ImportDatabase } from "../import.ts";
import {
  radarFindingsTable, radarJournalTable, radarProposalsTable, radarRunsTable, radarSettingsTable, radarTablesDdl,
} from "./schema.ts";

function parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T | null {
  try {
    const result = schema.safeParse(JSON.parse(String(body)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function openRadarStore(db: ImportDatabase) {
  db.exec(radarTablesDdl);
  const now = () => new Date().toISOString();
  return {
    findings(): Finding[] {
      return db.prepare(`SELECT body FROM ${radarFindingsTable} ORDER BY at DESC, rowid DESC`).all().flatMap(row => parsed(finding, row.body) ?? []);
    },
    finding(id: string): Finding | null {
      const row = db.prepare(`SELECT body FROM ${radarFindingsTable} WHERE id=?`).get(id);
      return row ? parsed(finding, row.body) : null;
    },
    putFinding(value: Finding) {
      db.prepare(`INSERT INTO ${radarFindingsTable} (id, body, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`)
        .run(value.id, JSON.stringify(finding.parse(value)), value.updatedAt);
    },
    proposals(runId?: string): Proposal[] {
      const rows = runId === undefined ? db.prepare(`SELECT body FROM ${radarProposalsTable} ORDER BY at, rowid`).all()
        : db.prepare(`SELECT body FROM ${radarProposalsTable} WHERE run_id=? ORDER BY at, rowid`).all(runId);
      return rows.flatMap(row => parsed(proposal, row.body) ?? []);
    },
    putProposal(value: Proposal) {
      db.prepare(`INSERT INTO ${radarProposalsTable} (id, run_id, body, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body`).run(value.id, value.runId, JSON.stringify(proposal.parse(value)), value.at);
    },
    /** The latest runs; `kind` — of one kind only (runs stored before R2 are watches). */
    runs(limit = 20, kind?: RunKind): RadarRun[] {
      const rows = kind === undefined
        ? db.prepare(`SELECT body FROM ${radarRunsTable} ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(limit)
        : db.prepare(`SELECT body FROM ${radarRunsTable} WHERE coalesce(json_extract(body, '$.kind'), 'watch') = ?
            ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(kind, limit);
      return rows.flatMap(row => parsed(radarRun, row.body) ?? []);
    },
    run(id: string): RadarRun | null {
      const row = db.prepare(`SELECT body FROM ${radarRunsTable} WHERE id=?`).get(id);
      return row ? parsed(radarRun, row.body) : null;
    },
    putRun(value: RadarRun) {
      db.prepare(`INSERT INTO ${radarRunsTable} (id, started_at, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
        .run(value.id, value.startedAt, JSON.stringify(radarRun.parse(value)));
    },
    settings(): RadarSettings {
      const row = db.prepare(`SELECT body FROM ${radarSettingsTable} WHERE id=1`).get();
      if (!row) return defaultRadarSettings;
      // Settings stored before the owner's domains, or before the search of opportunities, read with the defaults of what
      // they lack.
      // Settings stored before the threads were hidden (no `showThreads`): hidden threads and no records in the main
      // chat — the owner reads the outcome in Ledger.
      try {
        const { projectId: _projectId, ...defaults } = defaultRadarSettings;
        const stored = JSON.parse(String(row.body));
        const hidden = stored && typeof stored === "object" && !("showThreads" in stored) ? { announceRuns: false, showThreads: false } : {};
        return radarSettings.safeParse({ ...defaults, ...stored, ...hidden }).data ?? defaultRadarSettings;
      } catch {
        return defaultRadarSettings;
      }
    },
    /** Settings of the form before hidden threads are stored: the threads made then are still visible in BB's list. */
    visibilityPending(): boolean {
      const row = db.prepare(`SELECT body FROM ${radarSettingsTable} WHERE id=1`).get();
      return row !== undefined && !String(row.body).includes("\"showThreads\"");
    },
    saveSettings(value: RadarSettings) {
      const body = JSON.stringify(radarSettings.parse(value));
      if (db.prepare(`SELECT body FROM ${radarSettingsTable} WHERE id=1`).get()?.body === body) return false;
      db.prepare(`INSERT INTO ${radarSettingsTable} (id, body, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`)
        .run(body, now());
      return true;
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${radarJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actor, now(), action, JSON.stringify(detail));
    },
  };
}

export type RadarStore = ReturnType<typeof openRadarStore>;
