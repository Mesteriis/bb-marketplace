// T1550, D1190: исполнитель «Новой задачи» — опубликованный агент или свой. Чужой черновик не публикуется: его содержимое
// и права никто в этом окне не видел.
import { allowsExecutor, ATTESTABLE_PROVIDERS } from "../../core/domain/executor-providers.ts";
import type { AgentView, RoleView } from "../../core/application/view/roster-read.ts";
import type { commandIds } from "../command-id.ts";
import type { QuickPorts, RosterAnswer, RosterPort } from "../ports.ts";
import { chosenRights, rightsFor } from "../roster/rights-model.ts";
import { grantOf } from "../roster/server-lists.ts";
import { answered, refused, rosterDone, stopAt } from "./quick-stop.ts";

export const EXECUTOR_DEPARTMENT = "mechanicus";
const EXECUTOR_NAME = "Исполнитель";
const OWN_NAME = /^Исполнитель( \d+)?$/;
const TOOLS = ["result.report", "task.transition"] as const;

type CommandIds = ReturnType<typeof commandIds>;
type RoleBody = Parameters<RosterPort["createRole"]>[0];
type AgentBody = Parameters<RosterPort["createAgent"]>[0];
type ModelChoice = NonNullable<AgentView["current"]>["model"];

/** What this window has begun to create; kept beyond one run. `id` — once the server has answered. */
export interface OwnExecutor {
  role?: { readonly body: RoleBody; readonly id?: string } | undefined;
  agent?: { readonly body: AgentBody; readonly id?: string } | undefined;
}

export interface PlannedExecutor {
  readonly name: string;
  readonly rights: readonly string[];
}

/** The first of «Исполнитель», «Исполнитель 2», … that nobody has. */
function freeName(taken: readonly { readonly name: string }[]): string {
  const names = new Set(taken.map((one) => one.name));
  let name = EXECUTOR_NAME;
  for (let next = 2; names.has(name); next += 1) name = `${EXECUTOR_NAME} ${next}`;
  return name;
}

/** The rights of the template that are given to an agent: what the form of a role offers, all of them. */
const templateRights = async (ports: QuickPorts): Promise<string[]> =>
  chosenRights(rightsFor(EXECUTOR_DEPARTMENT, [], await ports.roster.options()));

/** Ошибка чтения ограничений закрывает пуск. Создание задачи без пуска может продолжиться. */
export function executorProviders(ports: QuickPorts, launch = true): Promise<readonly string[]> {
  const read = ports.allowedProviders?.() ?? Promise.resolve(ATTESTABLE_PROVIDERS);
  return launch ? read : read.catch(() => []);
}

/**
 * May the published agent run a task. `current` is what the latest revision was built from: with a draft on top the published
 * model is not known here, and the server decides.
 */
export function fitsLaunch({ publishedRevId, current, revisions }: AgentView, allowed: readonly string[] = ATTESTABLE_PROVIDERS): boolean {
  return publishedRevId !== null && (current === null || revisions[0]?.id !== publishedRevId || allowsExecutor(current.model.providerId, allowed));
}

/** Manual selection can defer to the server, but automatic selection needs the published model. */
export function knownExecutor(agent: AgentView, allowed: readonly string[]): boolean {
  return agent.current !== null && agent.revisions[0]?.id === agent.publishedRevId && fitsLaunch(agent, allowed);
}

/** `claude-sonnet-5-6` → 506; a date at the end is not a version; another name → 0. */
function sonnetVersion({ modelId }: ModelChoice): number {
  const [, major, minor] = /^claude-sonnet-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(modelId.replace(/\[1m\]$/, "")) ?? [];
  return Number(major ?? 0) * 100 + Number(minor ?? 0);
}

/** The model of a new executor: the newest Sonnet of those that can be launched, else its alias, else the first of them. */
function modelOf(models: readonly ModelChoice[], allowed: readonly string[]): ModelChoice | undefined {
  const fit = models.filter(({ providerId }) => allowsExecutor(providerId, allowed));
  const [newest] = fit.filter(one => sonnetVersion(one) > 0).sort((a, b) =>
    sonnetVersion(b) - sonnetVersion(a) || Number(a.modelId.endsWith("[1m]")) - Number(b.modelId.endsWith("[1m]"))
    || a.modelId.length - b.modelId.length);
  return newest ?? fit.find(({ modelId }) => modelId === "sonnet") ?? fit.find(({ modelId }) => modelId === "sonnet[1m]") ?? fit[0];
}

/** The executor of the run: the one chosen; else a published one that can be launched, else the agent this window has begun. */
export function executorOf(agents: readonly AgentView[], profileId: string | null, own: OwnExecutor, allowed: readonly string[] = ATTESTABLE_PROVIDERS): AgentView | undefined {
  const live = agents.filter((one) => !one.archived);
  const published = live.filter((one) => one.publishedRevId !== null);
  if (profileId !== null) return published.find((one) => one.profileId === profileId);
  return published.find((agent) => knownExecutor(agent, allowed)) ?? live.find((one) => one.publishedRevId === null && one.profileId === own.agent?.id);
}

/** Its role: the one this window has made, else one that gives exactly what a new one would. */
export async function executorRole(ports: QuickPorts, own: OwnExecutor): Promise<RoleView | undefined> {
  const roles = (await ports.roster.roles()) ?? [];
  const made = roles.find((one) => one.roleId === own.role?.id);
  if (made !== undefined) return made;
  const rights = await templateRights(ports);
  const same = (one: RoleView) => one.permissions.length === rights.length && rights.every((right) => one.permissions.includes(right));
  return roles.find((one) => one.department === EXECUTOR_DEPARTMENT && OWN_NAME.test(one.name) && same(one));
}

/** What a new executor would be: for the words of the window before anything is sent. */
export async function plannedExecutor(ports: QuickPorts, own: OwnExecutor): Promise<PlannedExecutor> {
  const agents = await ports.roster.agents();
  const begun = agents.find((one) => !one.archived && one.publishedRevId === null && one.profileId === own.agent?.id);
  return { name: begun?.name ?? freeName(agents), rights: await templateRights(ports) };
}

/** A creation whose answer is not known is repeated as it was, so it runs once; a refused one is forgotten. */
async function createOwn(ids: CommandIds, key: unknown, send: (commandId: string) => Promise<RosterAnswer>, forget: () => void): Promise<string> {
  const answer = await send(ids.of(key));
  if (answered(answer)) ids.drop(key);
  if (!answer.ok && answered(answer)) forget();
  return rosterDone(answer);
}

export async function makeRole(ports: QuickPorts, ids: CommandIds, own: OwnExecutor): Promise<void> {
  const sent = own.role?.id === undefined ? own.role?.body : undefined;
  const body = sent ?? { name: freeName((await ports.roster.roles()) ?? []), department: EXECUTOR_DEPARTMENT, permissions: await templateRights(ports) };
  own.role = { body };
  const id = await createOwn(ids, ["role", body], (commandId) => ports.roster.createRole(body, commandId), () => (own.role = undefined));
  own.role = { body, id };
}

async function newAgent(ports: QuickPorts, roleId: string, launch: boolean): Promise<AgentBody> {
  const [models, allowed] = await Promise.all([ports.roster.models(), executorProviders(ports, launch)]);
  const enabled = modelOf(models ?? [], allowed);
  const model = enabled ?? (launch ? undefined : modelOf(models ?? [], ATTESTABLE_PROVIDERS)) ?? stopAt({ kind: "noModel" });
  return { name: freeName(await ports.roster.agents()), roleId, model, tools: [...TOOLS] };
}

export async function makeAgent(ports: QuickPorts, ids: CommandIds, own: OwnExecutor, roleId: string, launch = true): Promise<void> {
  const sent = own.agent?.id === undefined && own.agent?.body.roleId === roleId ? own.agent.body : undefined;
  const body = sent ?? await newAgent(ports, roleId, launch);
  own.agent = { body };
  const id = await createOwn(ids, ["agent", body], (commandId) => ports.roster.createAgent(body, commandId), () => (own.agent = undefined));
  own.agent = { body, id };
}

/** The rights of a new agent are wider than nothing: the window has named them, so the list is confirmed as sent. */
export async function publishAgent(ports: QuickPorts, ids: CommandIds, { profileId, profileRev, revisions }: AgentView): Promise<void> {
  const draft = revisions[0];
  if (draft?.state !== "draft") stopAt({ kind: "stuck" });
  const body = { profileId, revisionId: draft!.id, expectedRev: profileRev };
  const publish = async (sent: Parameters<RosterPort["publish"]>[0]) => {
    const answer = await ports.roster.publish(sent, ids.of(["publish", sent]));
    if (answered(answer)) ids.drop(["publish", sent]);
    return answer;
  };
  const asked = await publish(body);
  if (asked.ok || asked.code !== "grant_expand_required") return void rosterDone(asked);
  const grant = grantOf(asked.params) ?? stopAt(refused(asked.code));
  rosterDone(await publish({ ...body, grant, byOwnerKey: true }));
}
