// The project every Ledger agent thread opens in: BB's personal project, with a personal workspace — no checkout and no
// worktree of any repository (an agent reads an untrusted contract or the web; it never needs a repository). BB names its
// personal project in `projects.list({ includePersonal: true })` (`kind: "personal"`); a personal workspace is accepted
// only together with that project's id.
export type ProjectLister = (args: { includePersonal: true }) => Promise<readonly { id: string; kind?: string }[]>;

/** Said when BB does not name a personal project: no agent thread opens anywhere else. */
export const noPersonalProject = "BB не назвал личный проект: треды агентов Ledger открываются только в нём, без рабочей копии репозитория.";

/** The personal project's id, asked once and kept (it never changes); `null` — BB named none (asked again next time). */
export function personalProject(list: ProjectLister) {
  let known: string | null = null;
  return async (): Promise<string | null> => {
    if (known) return known;
    const projects = await list({ includePersonal: true });
    known = projects.find(project => project.kind === "personal")?.id ?? null;
    return known;
  };
}
