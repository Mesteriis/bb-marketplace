// What the reset dialog may offer for a preview, and what it warns of. Pure.
import type { GitResult } from "./git.ts";

export type ResetPreview = NonNullable<GitResult["resetPreview"]>;
export type ResetWarning = "published" | "protected" | "detached" | "lost-files" | "blocked-files" | "unstaged" | "submodules";
export type ResetVerdict = {confirmable: boolean; refusal: "nothing-to-do" | "in-the-way" | "blocked" | "submodules" | null; warnings: ResetWarning[]; needsAcknowledge: boolean};

export function resetVerdict(preview: ResetPreview): ResetVerdict {
  const warnings: ResetWarning[] = [];
  if (preview.published > 0) warnings.push("published");
  if (preview.protectedBranch && preview.dropped.count > 0) warnings.push("protected");
  if (preview.branch === null) warnings.push("detached");
  const files = preview.affected.paths.length > 0;
  if (files && preview.affected.kind === "lost") warnings.push("lost-files");
  if ((preview.blocked?.paths.length ?? 0) > 0 || (files && preview.affected.kind === "blocked")) warnings.push("blocked-files");
  if (files && preview.affected.kind === "unstaged" && preview.mode === "mixed") warnings.push("unstaged");
  if ((preview.submodules?.paths.length ?? 0) > 0) warnings.push("submodules");
  const inWay = preview.inTheWay.paths.length > 0 || preview.inTheWay.omitted > 0;
  const refusal = warnings.includes("submodules") ? "submodules" as const : inWay ? "in-the-way" as const : warnings.includes("blocked-files") ? "blocked" as const
    : preview.unchanged && preview.mode === "soft" ? "nothing-to-do" as const : null;
  return {confirmable: refusal === null, refusal, warnings, needsAcknowledge: warnings.includes("lost-files")};
}
