import type { Action, summarize } from "../../core/import-plan.ts";

export type ScreenState<T> =
  | { status: "loading" | "empty" | "forbidden" | "error" }
  | { status: "ready"; data: T };

type OverviewRow = { id: string; title: string; detail: string; status?: string };
type OverviewTask = OverviewRow & { completed?: boolean };
export type OverviewData = {
  period: { label: string; status: string } | null;
  metrics: readonly { label: string; value: string; detail?: string }[];
  tasks: readonly OverviewTask[];
  history: readonly OverviewRow[];
};
export type OverviewProps = {
  state: ScreenState<OverviewData>;
  showTitle?: boolean;
  openClose?: () => void;
  openTask?: (taskId: OverviewTask["id"]) => void;
  openHistory?: () => void;
};

type Totals = ReturnType<typeof summarize>;
type Counts = Readonly<Record<Action, number>>;

export type ImportSummary = Totals & {
  token: string;
  counts: Counts;
  matched: Totals;
  differences: ReadonlyArray<{ key: ReadonlyArray<string | number>; action: "stale" | "conflict" }>;
};

export type ImportJournalEntry = {
  token: string;
  appliedAt: string;
  counts: Counts;
};

export type ImportMapping = { archive: string; connections: Record<string, string> };

export type ImportSource = {
  source: { id: string; label: string; connections: readonly string[] };
  mapping: ImportMapping;
  /** Change whenever the prepared snapshots or destination revision changes. */
  revision: string;
};

type ImportTarget = { sourceId: string; revision: string };
export type PreviewRequest = ImportTarget & { mapping: ImportMapping };
export type ApplyRequest = ImportTarget & { token: string };
export type ImportResult =
  | { ok: true; data: ImportSummary }
  | { ok: false; code: "stale" | "conflict" | "forbidden" | "invalid_mapping" | "unavailable" };

export type MacTowerImportProps = {
  state: ScreenState<ImportSource>;
  /** Prepare the mapping and return the importer's authoritative preview token. */
  preview: (input: PreviewRequest) => Promise<ImportResult>;
  /** Check the target revision and apply the token through the transactional importer. */
  apply: (input: ApplyRequest) => Promise<ImportResult>;
};
