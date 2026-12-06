/** Gitea and GitLab have no draft field to write: a draft is a mark at the start of the title. */
export type MarkedForge = "gitea" | "gitlab";
const prefix = {gitea: "WIP: ", gitlab: "Draft: "} as const;
/** The marks each forge itself reads as a draft (case aside). */
export const draftPrefix = {gitea: /^\s*(?:WIP:|\[WIP\])\s*/i, gitlab: /^\s*(?:\[Draft\]|\(Draft\)|Draft:)\s*/i} as const;
/** Every draft mark a person may type: `WIP:`, `Draft:`, `[WIP]`, `[Draft]` (and GitLab's `(Draft)`). */
const typedMark = /^\s*(?:(?:WIP|Draft)\s*:|\[(?:WIP|Draft)\]|\(Draft\))\s*/i;

/** The title without the forge's own draft mark. */
export const unmarkDraft = (forge: MarkedForge, title: string) => title.replace(draftPrefix[forge], "");
/** The title as a draft: the forge's mark once, whatever marks (of either forge) were there before. */
export const markDraft = (forge: MarkedForge, title: string) => newDraftTitle(forge, title);

/** The title of a pull request that is created as a draft: any marks already at its start are removed, then the forge's one is put. */
export function newDraftTitle(forge: MarkedForge, title: string): string {
  let rest = title;
  for (let step = 0; step < 10 && typedMark.test(rest); step++) rest = rest.replace(typedMark, "");
  return prefix[forge] + rest;
}
