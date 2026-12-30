// The conditions of the launch the release window shows (P4-14 (9)(в)), checked before anything is drawn: one foreign
// answer and none of them is shown.
import type { AgentView } from "../../core/application/view/roster-read.ts";
import type { TeamView } from "../ports.ts";
import { releaseBarrier, releaseStateOf, type ReleaseState } from "./hold-state.ts";
import { isTeamView } from "./team-shape.ts";

export interface Conditions {
  readonly state: ReleaseState;
  readonly team: TeamView;
  readonly agents: readonly AgentView[];
  readonly barrier: ReturnType<typeof releaseBarrier>;
}

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});

/** Only what the window draws of an agent. */
function isAgent(value: unknown): boolean {
  const { profileId, name, archived, publishedRevId, revisions, current } = fields(value);
  if (typeof profileId !== "string" || typeof name !== "string" || typeof archived !== "boolean" || !Array.isArray(revisions)) return false;
  if (publishedRevId !== null && typeof publishedRevId !== "string") return false;
  return current === null || typeof fields(fields(current)["model"])["modelId"] === "string";
}

const rows = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/**
 * BB project → the name of the project bound to it by an active binding (D1085). The owner signs the ids; a list that
 * was not read or has a foreign shape names none of them.
 */
export function projectNames(snapshot: unknown): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const project of rows(fields(snapshot)["projects"])) {
    const { name, bindings } = fields(project);
    for (const binding of rows(bindings)) {
      const { bbProjectId, state } = fields(binding);
      if (state === "active" && typeof bbProjectId === "string" && typeof name === "string") names.set(bbProjectId, name);
    }
  }
  return names;
}

export function conditionsOf(diagnostics: unknown, team: unknown, agents: unknown): Conditions | null {
  const state = releaseStateOf(diagnostics);
  if (state === null || !isTeamView(team) || !Array.isArray(agents) || !agents.every(isAgent)) return null;
  return { state, team, agents: agents as readonly AgentView[], barrier: releaseBarrier(diagnostics) };
}
