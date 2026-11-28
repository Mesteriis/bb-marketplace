// Optional project scope for notes RPC calls.
export function projectInput(projectId?: string) {
  return projectId === undefined ? {} : { projectId };
}
