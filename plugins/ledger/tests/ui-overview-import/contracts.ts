import type { createImporter } from "../../src/adapters/bb/import.ts";
import type { ImportJournalEntry, ImportSummary } from "../../src/ui/overview-import/index.ts";

type Assert<T extends true> = T;
type Importer = ReturnType<typeof createImporter>;

export type PreviewUsesImporterSummary = Assert<ReturnType<Importer["preview"]> extends ImportSummary ? true : false>;
export type ApplyUsesImporterSummary = Assert<ReturnType<Importer["apply"]> extends ImportSummary ? true : false>;
export type JournalUsesImporterEntries = Assert<ReturnType<Importer["journal"]> extends ImportJournalEntry[] ? true : false>;
