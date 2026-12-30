// The server a project lives on (screens.md §2): name, link state and whether it takes assignments. Also the string
// catalogue of the project list, shared by its components.
import { ru } from "../i18n/ru.ts";
import { UI_PROJECTS_RU } from "../i18n/ru/ui-projects.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";
import type { UiProjectsKey } from "../../core/i18n/keys/ui-projects.ts";
import type { ServerNode } from "../ports.ts";
import { confirmedAtLabel } from "../state/connection.ts";
import type { ShellKey } from "../shell/i18n.ts";

export type ProjectsKey = UiProjectsKey | ShellKey;
export type ProjectsTranslator = Translator<ProjectsKey>;

// Until the integrator adds the `ui-projects` area to the aggregators, the list merges it itself.
function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const projectsT: ProjectsTranslator = createTranslator({ ...ru, ...UI_PROJECTS_RU }, { strict: underTest() });

export const serverName = (t: ProjectsTranslator, node: ServerNode): string =>
  node.local || node.name === null ? t("projects.local") : node.name;

/** Only an admitted node takes new work (card check 4). */
export const acceptsAssignments = (node: ServerNode): boolean => node.admission === "admitted";

/** Why a node is out of admission; null for an admitted one. */
export const admissionLabel = (t: ProjectsTranslator, node: ServerNode): string | null =>
  node.admission === "admitted" ? null : t(`projects.admission.${node.admission}` satisfies ProjectsKey);

/** The server label of one row. */
export function ServerBadge({ t, node }: { readonly t: ProjectsTranslator; readonly node: ServerNode }) {
  return <span data-part="server" title={t("projects.server")}>{serverName(t, node)}</span>;
}

function freshness(t: ProjectsTranslator, node: ServerNode, now: number, timeZone: string): string | null {
  if (node.linkState !== "down") return null;
  if (node.confirmedAt === null) return t("projects.unconfirmed");
  return t("projects.stale", { time: confirmedAtLabel(node.confirmedAt, now, timeZone) });
}

/** The group header of a node: name, link, how old the shown data is and why it takes no work. */
export function ServerState({ t, node, now, timeZone }: { readonly t: ProjectsTranslator; readonly node: ServerNode; readonly now: number; readonly timeZone: string }) {
  const age = freshness(t, node, now, timeZone);
  const admission = admissionLabel(t, node);
  return (
    <>
      <span data-part="label">{serverName(t, node)}</span>
      <span data-part="note">{t(`projects.link.${node.linkState}` satisfies ProjectsKey)}</span>
      {age === null ? null : <span data-part="note">{age}</span>}
      {admission === null ? null : <span data-part="mark">{admission}</span>}
    </>
  );
}
