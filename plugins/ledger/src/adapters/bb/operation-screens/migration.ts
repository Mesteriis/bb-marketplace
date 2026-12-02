import type { ImportJournalEntry, ImportMapping, ImportResult, ImportSource, ImportSummary, MacTowerImportProps } from "../../../ui/overview-import/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import type { OperationCall } from "./session.ts";

const sameSource = (source: ImportSource, input: { sourceId: string; revision: string }) =>
  source.source.id === input.sourceId && source.revision === input.revision;

export function createImportActions(
  call: OperationCall, source: ImportSource, refreshJournal: () => Promise<readonly ImportJournalEntry[]>,
  refreshSource: () => Promise<ImportSource | null>,
): Pick<MacTowerImportProps, "preview" | "apply"> {
  let reviewed: { mapping: ImportMapping; summary: ImportSummary } | undefined;

  function failure(error: unknown): ImportResult {
    const code = error instanceof LedgerClientError ? error.code : undefined;
    if (code === "conflict") return { ok: false, code: "stale" };
    if (code === "forbidden" || code === "session_ended") return { ok: false, code: "forbidden" };
    return { ok: false, code: "unavailable" };
  }

  return {
    async preview(input) {
      reviewed = undefined;
      if (!sameSource(source, input)) return { ok: false, code: "stale" };
      try {
        const current = await call<ImportSource | null>("archive", "import.source");
        if (!current || !sameSource(current, input)) {
          await refreshSource();
          return { ok: false, code: "stale" };
        }
        const mapping = { archive: input.mapping.archive, connections: { ...input.mapping.connections } };
        const summary = await call<ImportSummary>("archive", "import.preview", { mapping });
        reviewed = { summary, mapping };
        return { ok: true, data: summary };
      } catch (error) { return failure(error); }
    },
    async apply(input) {
      const prior = reviewed;
      reviewed = undefined;
      if (!sameSource(source, input) || !prior || prior.summary.token !== input.token) return { ok: false, code: "stale" };
      if (prior.summary.counts.conflict) return { ok: false, code: "conflict" };
      try {
        const data = await call<ImportSummary>("archive", "import.apply", { mapping: prior.mapping, confirmation: input.token });
        const journal = await refreshJournal();
        if (!journal.some(entry => entry.token === input.token)) return { ok: false, code: "unavailable" };
        return { ok: true, data };
      } catch (error) {
        const result = failure(error);
        if (!result.ok && result.code === "stale") await refreshSource().catch(() => undefined);
        return result;
      }
    },
  };
}
