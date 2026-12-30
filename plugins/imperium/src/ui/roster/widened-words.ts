// The words for an entry of the list the owner signs (P4-15, D1016). The kinds are those `widenedRights` of
// `core/organization/revision.ts` builds; a value this file does not know stays a code with a mark, never hidden.
import type { ProjectRow, ServerNode } from "../ports.ts";
import type { RosterOptions } from "../../core/application/view/roster-read.ts";
import { projectsT, serverName } from "../projects/server-badge.tsx";
import { nameOf, phrase, type RosterTranslator } from "./text.ts";

export interface Names {
  readonly options: RosterOptions;
  /** undefined: not read. */
  readonly nodes: readonly ServerNode[] | undefined;
  readonly projects: readonly ProjectRow[] | undefined;
}

export interface Line {
  readonly text: string;
  /** What the server calls it, shown small beside the words. */
  readonly code?: string;
  readonly note?: string;
  /** Lower is shown higher: rights, projects, isolation and writing first, the settings of the model last. */
  readonly group: number;
}

const GROUP = { right: 0, authority: 1, project: 2, isolation: 3, write: 4, workspace: 5, capability: 6, place: 7, model: 8, tuning: 9, delivery: 10 } as const;

type Words = Omit<Line, "group">;
/** `value` is what follows the prefix; null: not a value this file knows. */
type Describe = (t: RosterTranslator, value: string, names: Names, entry: string) => Words | null;

/** A phrase with the value put into it. */
const said = (key: string): Describe => (t, value, _names, entry) => {
  const text = phrase(t, key, { value });
  return text === null ? null : { text, code: entry };
};

/** One phrase for each value of a closed list. */
const oneOf = (key: string): Describe => (t, value, _names, entry) => {
  const text = phrase(t, `${key}.${value}`);
  return text === null ? null : { text, code: entry };
};

const permission: Describe = (t, value, { options }) => {
  const name = nameOf(t, "right", value);
  if (name === value) return { text: t("roster.publish.kind.permission", { value }), note: t("roster.publish.unknownRight") };
  const own = options.actions.some((one) => one.action === value && one.ownTask);
  return { text: t("roster.publish.kind.permission", { value: name }), code: value, ...(own ? { note: t("roster.publish.ownTask") } : {}) };
};

const node: Describe = (t, value, { nodes }) => {
  const found = nodes?.find((one) => one.nodeId === value);
  if (found !== undefined) return { text: t("roster.publish.kind.node", { value: serverName(projectsT, found) }), code: value };
  return { text: t("roster.publish.kind.node", { value }), ...(nodes === undefined ? {} : { note: t("roster.publish.unknownNode") }) };
};

const project: Describe = (t, value, { projects }, entry) => {
  if (value === "*") return { text: t("roster.publish.projectAll"), code: entry };
  const name = projects?.find((one) => one.projectId === value)?.name ?? value;
  return { text: t("roster.publish.project", { value: name }), code: entry };
};

const write: Describe = (t, value) => ({ text: value === "." ? t("roster.publish.writeAll") : t("roster.publish.kind.write", { value }) });

/** `provider:model`; the model's own name is what follows the provider. */
const model: Describe = (t, value) => {
  const name = value.slice(value.indexOf(":") + 1);
  return { text: t("roster.publish.kind.model", { value: name }), ...(name === value ? {} : { code: value }) };
};

const reasoning: Describe = (t, value, _names, entry) =>
  ({ text: value === "default" ? t("roster.publish.reasoningDefault") : t("roster.publish.reasoning", { value }), code: entry });

const session: Describe = (t, value, _names, entry) =>
  ({ text: value === "{}" ? t("roster.publish.sessionNone") : t("roster.publish.session", { value }), code: entry });

const net: Describe = (t, value, _names, entry) =>
  ({ text: value === "*" ? t("roster.publish.netAll") : t("roster.publish.net", { value }), code: entry });

const hosts: Describe = (t, value, _names, entry) => (value === "empty" ? { text: t("roster.publish.hostsEmpty"), code: entry } : null);

const limit: Describe = (t, value, _names, entry) => {
  const name = phrase(t, `roster.publish.limitName.${value}`);
  return name === null ? null : { text: t("roster.publish.limit", { value: name }), code: entry };
};

const reviewerOf: Describe = (t, value, _names, entry) => ({ text: t("roster.publish.reviewerOf", { value: nameOf(t, "department", value) }), code: entry });

const flag: Describe = (t, value, _names, entry) => (value === "create_tasks" ? { text: t("roster.publish.createTasks"), code: entry } : null);

/** `kind:ref` of a knowledge scope. */
const knowledge: Describe = (t, value, _names, entry) => {
  const [kind, ...ref] = value.split(":");
  const text = phrase(t, `roster.publish.knowledge.${kind!}`, { value: ref.join(":") });
  return text === null ? null : { text, code: entry };
};

const host: Describe = (t, value) => ({ text: t("roster.publish.host", { value }) });

/** A longer prefix stands before a shorter one that starts it. */
const KINDS: readonly (readonly [prefix: string, group: number, describe: Describe])[] = [
  ["permission:", GROUP.right, permission],
  ["change_requirements:", GROUP.authority, oneOf("roster.publish.changeRequirements")],
  ["accept:", GROUP.authority, said("roster.publish.accept")],
  ["approvals:-", GROUP.authority, said("roster.publish.removed.approvals")],
  ["constraints:-", GROUP.authority, said("roster.publish.removed.constraints")],
  ["env:-", GROUP.authority, said("roster.publish.removed.env")],
  ["stop_rules:-", GROUP.authority, said("roster.publish.removed.stopRules")],
  ["flag:", GROUP.authority, flag],
  ["limit:", GROUP.authority, limit],
  ["project:", GROUP.project, project],
  ["isolation:profile:", GROUP.isolation, oneOf("roster.publish.isolation")],
  ["isolation:requires_enforced:", GROUP.isolation, oneOf("roster.publish.requiresEnforced")],
  ["write:", GROUP.write, write],
  ["workspace:", GROUP.workspace, oneOf("roster.publish.workspace")],
  ["command:", GROUP.capability, said("roster.publish.command")],
  ["knowledge:", GROUP.capability, knowledge],
  ["mcp:", GROUP.capability, said("roster.publish.mcp")],
  ["net.policy:", GROUP.capability, said("roster.publish.netPolicy")],
  ["net:", GROUP.capability, net],
  ["reviewer_of:", GROUP.capability, reviewerOf],
  ["skill:", GROUP.capability, said("roster.publish.skill")],
  ["team:", GROUP.capability, said("roster.publish.team")],
  ["node:", GROUP.place, node],
  ["host:", GROUP.place, host],
  ["hosts:", GROUP.place, hosts],
  ["env:", GROUP.place, said("roster.publish.env")],
  ["model:", GROUP.model, model],
  ["model.dev_policy:", GROUP.tuning, said("roster.publish.devPolicy")],
  ["model.reasoning:", GROUP.tuning, reasoning],
  ["model.session:", GROUP.tuning, session],
  ["delivery:", GROUP.delivery, oneOf("roster.publish.delivery")],
];

export function lineOf(t: RosterTranslator, entry: string, names: Names): Line {
  const kind = KINDS.find(([prefix]) => entry.startsWith(prefix));
  const words = kind === undefined ? null : kind[2](t, entry.slice(kind[0].length), names, entry);
  // An entry without words is shown high up: nothing says it matters less.
  return words === null ? { text: entry, note: t("roster.publish.unknownKind"), group: GROUP.right } : { ...words, group: kind![1] };
}
