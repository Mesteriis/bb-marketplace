import { useMemo } from "react";
import { riskLabels } from "../core/diff-risk-labels.ts";
import { fileRisks } from "../core/diff-risks.ts";
import { useT } from "./i18n/use-t.tsx";

/**
 * The warnings a file's diff carries, as small labels: hidden direction characters (Trojan Source) and weakened tests. Nothing
 * for a clean file; a path with a direction control is marked also for a file without its patch (binary, a rename without edits). The title says what was counted and where; it never holds a line of the file.
 */
export function RiskChips({path, patch}: {path: string; patch: string | null | undefined}) {
  const t = useT();
  const labels = useMemo(() => riskLabels(fileRisks(path, patch ?? ""), t), [path, patch, t]);
  return <>{labels.map(label => <span key={label.kind} className="g-chip warn git-risk" title={label.title}>{label.text}</span>)}</>;
}
