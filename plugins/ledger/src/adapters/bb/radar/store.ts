// Persistence of «Фискальный радар»: findings and proposals are rewritten whole (their history lives inside them and
// in the journal), runs keep their own record, nothing is ever deleted.
import { keptOwnerDomains } from "../../../core/radar/sources.ts";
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

const parsedJson = (value: unknown) => {
  try {
    return JSON.parse(String(value)) as unknown;
  } catch {
    return null;
  }
};

/** The journal record of the threads of settings stored before hidden threads: they are hidden once. */
export const earlierThreadsAction = "radar.threadsHidePending";

export function openRadarStore(db: ImportDatabase) {
  db.exec(radarTablesDdl);
  const now = () => new Date().toISOString();
  const record = (actor: string, action: string, detail: unknown) => {
    db.prepare(`INSERT INTO ${radarJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actor, now(), action, JSON.stringify(detail));
  };
  /**
   * On a write path (opening, saving settings, the tick): settings stored before hidden threads (no `showThreads`) name
   * their threads — the main chat and the runs' subthreads — in the journal once, before anything rewrites the
   * settings, so a save or a new main chat cannot lose them.
   */
  function noteEarlierThreads() {
    const row = db.prepare(`SELECT body FROM ${radarSettingsTable} WHERE id=1`).get();
    if (!row || String(row.body).includes("\"showThreads\"")) return;
    if (db.prepare(`SELECT 1 FROM ${radarJournalTable} WHERE action=? LIMIT 1`).get(earlierThreadsAction)) return;
    const stored = parsedJson(row.body) as { mainThreadId?: unknown } | null;
    const main = typeof stored?.mainThreadId === "string" ? stored.mainThreadId : null;
    const runs = db.prepare(`SELECT body FROM ${radarRunsTable} ORDER BY started_at DESC, rowid DESC LIMIT 200`).all()
      .flatMap(item => parsed(radarRun, item.body) ?? []);
    const threads = [...new Set([main, ...runs.flatMap(run => [run.researcher?.threadId, run.verifier?.threadId])]
      .filter((id): id is string => typeof id === "string"))];
    record("radar", earlierThreadsAction, { main, threads });
  }
  noteEarlierThreads();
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
        // Settings stored while the agents' threads opened in a chosen project carry its `projectId`: dropped, the threads
        // open in BB's personal project now.
        const parsed = JSON.parse(String(row.body));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultRadarSettings;
        const { projectId: _projectId, ...stored } = parsed;
        const defaults = defaultRadarSettings;
        const hidden = stored && typeof stored === "object" && !("showThreads" in stored) ? { announceRuns: false, showThreads: false } : {};
        // Domains stored before the stricter check (a public suffix, a subdomain of a built-in one) are dropped, the rest kept.
        const domains = stored && typeof stored === "object" && Array.isArray(stored.domains) ? { domains: keptOwnerDomains(stored.domains) } : {};
        return radarSettings.safeParse({ ...defaults, ...stored, ...hidden, ...domains }).data ?? defaultRadarSettings;
      } catch {
        return defaultRadarSettings;
      }
    },
    noteEarlierThreads,
    /** Journal records of these actions, oldest first. */
    journal(actions: readonly string[]): { action: string; detail: unknown }[] {
      return db.prepare(`SELECT action, detail FROM ${radarJournalTable} WHERE action IN (${actions.map(() => "?").join(", ")}) ORDER BY sequence`)
        .all(...actions).map(row => ({ action: String(row.action), detail: parsedJson(row.detail) }));
    },
    saveSettings(value: RadarSettings) {
      noteEarlierThreads();
      const body = JSON.stringify(radarSettings.parse(value));
      if (db.prepare(`SELECT body FROM ${radarSettingsTable} WHERE id=1`).get()?.body === body) return false;
      db.prepare(`INSERT INTO ${radarSettingsTable} (id, body, at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`)
        .run(body, now());
      return true;
    },
    record,
  };
}

export type RadarStore = ReturnType<typeof openRadarStore>;
