// BB's projects as the plugin sees them, and BB's own check of a thread's start: a personal workspace is accepted only in
// the personal project — the server (BB 0.50.1) answers 400 «Personal workspaces are only supported for the personal
// project» otherwise. Every fake `threads.spawn` of Ledger's tests runs this check first, so a test of where an agent's
// thread opens proves what the real server would take.
export const personalProjectId = "personal-synthetic";
export const standardProjectId = "bb-main-synthetic";

export const bbProjects = [
  { id: personalProjectId, name: "Personal", kind: "personal" as const, gitRemoteUrl: null },
  { id: standardProjectId, name: "bb-main", kind: "standard" as const, gitRemoteUrl: "git@example.invalid:bb-main.git" },
];

/** `projects.list`: the personal project only when asked for it, as BB answers. */
export const listProjects = (args?: { includePersonal?: boolean }) => args?.includePersonal ? bbProjects : bbProjects.filter(row => row.kind !== "personal");

export class BbRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** BB's answer to a thread's start before any thread exists: throws as the server would. */
export function checkSpawn(args: { projectId?: string; environment?: { type?: string; workspace?: { type?: string } } }) {
  const personal = bbProjects.find(row => row.kind === "personal")!.id;
  if (!bbProjects.some(row => row.id === args.projectId)) throw new BbRequestError(404, "Project not found");
  if (args.environment?.type === "host" && args.environment.workspace?.type === "personal" && args.projectId !== personal) {
    throw new BbRequestError(400, "Personal workspaces are only supported for the personal project");
  }
}
