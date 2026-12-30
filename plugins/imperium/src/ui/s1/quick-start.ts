// T1550, D1184: «Новая задача → Запустить» — цепочка существующих команд из окна. Это не одна транзакция: что уже сделано,
// видно по чтениям, и повторный проход делает только оставшееся. Команды проверяет сервер, подписывает их прежний отправитель.
import { isStoredResult, type Result } from "../../core/application/result.ts";
import { commandIds, commandIdSpent } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";
import type { BbProjectCandidate, BoardCommand, ProjectsSnapshot, QuickPorts, StepCommand } from "../ports.ts";
import { executorOf, executorProviders, executorRole, makeAgent, makeRole, plannedExecutor, publishAgent, type OwnExecutor, type PlannedExecutor } from "./quick-executor.ts";
import { doneBy, refused, stopAt, Stopped, type Failure } from "./quick-stop.ts";
import { stepCommand, type StepId } from "./step-table.ts";
import { taskSeen, type TaskSeen } from "./task-facts.ts";

export type { Failure } from "./quick-stop.ts";

export type QuickStep = "bind" | "campaign" | "role" | "agent" | "publish" | "create" | "analyze" | "ready" | "assign" | "start";

export interface QuickFacts {
  /** The BB project is bound here. */
  readonly bound: boolean;
  /** The project has a campaign that takes tasks. */
  readonly campaign: boolean;
  /** What there is of the executor: published, an unpublished agent, only its role, or nothing. */
  readonly executor: "published" | "draft" | "role" | "none";
  /** The task of this run; null: not created yet. */
  readonly task: null | { readonly phase: string; readonly assigned: boolean; readonly attempt: boolean };
}

const EXECUTOR_STEPS: Readonly<Record<QuickFacts["executor"], readonly QuickStep[]>> = {
  published: [], draft: ["publish"], role: ["agent", "publish"], none: ["role", "agent", "publish"],
};

/** The steps of a task from where it stands. */
function taskSteps(task: QuickFacts["task"], launch: boolean): readonly QuickStep[] {
  const start: readonly QuickStep[] = launch ? ["start"] : [];
  if (task === null) return ["create", "analyze", "ready", "assign", ...start];
  const from: Readonly<Record<string, readonly QuickStep[]>> = { inbox: ["analyze", "ready", "assign"], analysis: ["ready", "assign"], ready: task.assigned ? [] : ["assign"] };
  const rest = from[task.phase];
  return rest === undefined || task.attempt ? [] : [...rest, ...start];
}

/** What is left to do, in the order of the table of the card. */
export function remaining(facts: QuickFacts, launch: boolean): readonly QuickStep[] {
  const project: QuickStep[] = facts.task === null
    ? [...(facts.bound ? [] : ["bind" as const]), ...(facts.campaign ? [] : ["campaign" as const])] : [];
  return [...project, ...EXECUTOR_STEPS[facts.executor], ...taskSteps(facts.task, launch)];
}

export interface QuickInput {
  /** The whole text of the owner: it is the title of the task and reaches the executor as it is. */
  readonly text: string;
  readonly bbProjectId: string;
  /** The agent chosen; null: the one the chain finds or creates. */
  readonly profileId: string | null;
  readonly launch: boolean;
}

export type QuickState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly input: QuickInput; readonly step: QuickStep | null }
  /** `created`: the task exists (`yes`), or the answer of its creation was lost (`maybe`): the input is not changed then. */
  | {
    readonly kind: "stopped"; readonly input: QuickInput; readonly step: QuickStep | null; readonly failure: Failure;
    readonly created: "yes" | "maybe" | null;
    /** The task, when it is known to exist. */
    readonly task: TaskRef | null;
  }
  | { readonly kind: "done"; readonly input: QuickInput; readonly task: TaskRef };

export interface TaskRef {
  readonly taskId: string;
  /** The Imperium project of the task: the board shows a task of the chosen project only. */
  readonly projectId: string;
}

/** Ids of the commands whose answer is unknown, and what was begun: one for all the windows of this client. */
export interface QuickMemory {
  readonly ids: ReturnType<typeof commandIds>;
  readonly own: OwnExecutor;
}

export const createQuickMemory = (): QuickMemory => ({ ids: commandIds(), own: {} });

/** What is typed and picked in the window and not yet a task; kept when the window closes. */
export interface QuickDraft {
  readonly text?: string;
  readonly bbProjectId?: string;
  readonly profileId?: string;
  /** The text of the chat input that was taken into the window: the draft belongs to the input and this text (D1209). */
  readonly from?: string;
  /** The BB project of the chat at that time: another one forgets what was picked. */
  readonly chat?: string;
  /** The task made of this text and left as it is: the window leads to it instead of making a second one. */
  readonly task?: TaskRef;
}

export interface QuickStart {
  draft(): QuickDraft;
  keep(patch: QuickDraft): void;
  /** Another draft, nothing of the old one. */
  replace(draft: QuickDraft): void;
  /** What the run would create if nobody is published. */
  planned(): Promise<PlannedExecutor>;
  state(): QuickState;
  subscribe(listener: () => void): () => void;
  /** A new run; one on its way is not started over. */
  run(input: QuickInput): Promise<QuickState>;
  /** Goes on from where the stopped run stands; `input` — what the window holds now, taken while there is no task. */
  resume(input?: QuickInput): Promise<QuickState>;
  /** Forgets the run: its task stays on the board at its step. */
  drop(): void;
  /** The window is gone: of one left without a text the picks are forgotten. */
  closed(): void;
}

/** The texts of the campaign the chain creates itself (card T1549, 2). */
const defaultCampaign = (projectId: string) => ({
  projectId, title: "Текущие задачи", goal: "Выполнять задачи владельца", basis: "Создано вместе с первой задачей",
  contract: {
    purpose: "Выполнять задачи владельца", scenarios: ["Задача из окна"], configurations: [], delivery: "Результат в рабочей копии исполнителя",
    authority: "Владелец", exclusions: [], acceptance: ["Владелец принимает результат"],
  },
  requirement: { code: "R-1", text: "Сделать то, что написано в задаче" },
});

/** Where the BB project stands: bound here to a project, or to be bound. */
function placeOf({ nodes, projects }: ProjectsSnapshot, found: readonly BbProjectCandidate[], bbProjectId: string) {
  const own = nodes.find((node) => node.local)?.nodeId;
  const project = projects.find((one) => one.bindings.some((b) => b.state === "active" && b.nodeId === own && b.bbProjectId === bbProjectId));
  return { projectId: project?.projectId, candidate: found.find((one) => one.bbProjectId === bbProjectId) };
}

/** A task here takes no steps: nothing left to do would read as done. */
const CLOSED_PHASES: ReadonlySet<string> = new Set(["cancelled", "archived"]);

/** The task of the run as it stands; a closed one stops the run. */
async function taskNow(ports: QuickPorts, made: TaskRef | undefined): Promise<TaskSeen | undefined> {
  if (made === undefined) return undefined;
  const task = taskSeen(await ports.steps.task(made.taskId)) ?? stopAt({ kind: "stuck" });
  if (CLOSED_PHASES.has(task.phase)) stopAt({ kind: "closed" });
  return task;
}

/** Another one is not put in the place of the chosen one: the owner picks. */
function executorNow(agents: Awaited<ReturnType<QuickPorts["roster"]["agents"]>>, { profileId, launch }: Pick<QuickInput, "profileId" | "launch">, own: OwnExecutor, allowed: readonly string[]) {
  const enabled = executorOf(agents, profileId, own, allowed);
  const agent = enabled ?? (launch ? undefined : executorOf(agents, profileId, own));
  if (profileId !== null && agent === undefined) stopAt({ kind: "executorGone" });
  return agent;
}

/** The reads of one pass: what is there now. */
async function read({ ports, input, own, task: made }: Run) {
  const [snapshot, found, agents, allowed] = await Promise.all([
    ports.projects.list(), ports.projects.candidates(), ports.roster.agents(), executorProviders(ports, input.launch),
  ]);
  const place = placeOf(snapshot, found, input.bbProjectId);
  if (place.projectId === undefined && place.candidate === undefined) stopAt({ kind: "noProject" });
  const campaignId = made !== undefined || place.projectId === undefined ? undefined
    : (await ports.board.createTargets()).find((one) => one.projectId === place.projectId)?.campaignId;
  const agent = executorNow(agents, input, own, allowed);
  const role = agent !== undefined ? undefined : await executorRole(ports, own);
  const task = await taskNow(ports, made);
  return { place, campaignId, agent, role, task };
}
type Seen = Awaited<ReturnType<typeof read>>;

function factsOf({ place, campaignId, agent, role, task }: Seen): QuickFacts {
  const executor = agent !== undefined ? (agent.publishedRevId !== null ? "published" : "draft") : role !== undefined ? "role" : "none";
  return {
    bound: place.projectId !== undefined, campaign: campaignId !== undefined, executor,
    task: task === undefined ? null : { phase: task.phase, assigned: task.assignment !== null, attempt: task.attempt !== null },
  };
}

type CreateCommand = BoardCommand & { readonly name: "task.create"; readonly scope: { readonly project: string; readonly campaign: string } };

interface Run {
  readonly ports: QuickPorts;
  /** Changed only between passes, while there is no task. */
  input: QuickInput;
  /** Ids and what was begun are not of one run: a repeat after a lost answer is the same command. */
  readonly ids: QuickMemory["ids"];
  readonly own: OwnExecutor;
  /** The task, once `task.create` has answered. */
  task?: TaskRef;
  /** Команда создания с неизвестным исходом. Повторяется с тем же телом и идентификатором. */
  creating?: CreateCommand;
}

async function bind({ ports, input }: Run, { place }: Seen): Promise<void> {
  const { nodeId, name, previous } = place.candidate!;
  const pair = { nodeId, bbProjectId: input.bbProjectId };
  const answer = await ports.projects.bind(previous === undefined
    ? { ...pair, newProjectName: name, expectedRev: 0 }
    : { ...pair, projectId: previous.projectId, expectedRev: previous.rev });
  if (!answer.ok) stopAt(refused(answer.error.i18n_key.replace(/^error\./, ""), answer.error.params));
}

async function campaign({ ports, ids }: Run, { place }: Seen): Promise<void> {
  // Another tab may have made it since the pass read: asked again right before.
  if ((await ports.board.createTargets()).some((one) => one.projectId === place.projectId)) return;
  const body = defaultCampaign(place.projectId!);
  const answer = await ports.campaign.create(body, ids.of(["campaign", body]));
  ids.drop(["campaign", body]);
  if (!answer.ok) stopAt(refused(answer.code));
}

/** A settled id is not used again: the same values later are a new command. */
function settle(ids: Run["ids"], command: unknown, result: unknown): void {
  if (isStoredResult(result) && commandIdSpent(result)) ids.drop(command);
}

function create(run: Run, { place, campaignId }: Seen): Promise<void> {
  const command = {
    name: "task.create" as const, scope: { project: place.projectId!, campaign: campaignId! },
    payload: { title: run.input.text.trim(), project_id: place.projectId! },
  };
  return sendCreate(run, { commandId: run.ids.of(command), ...command });
}

async function sendCreate(run: Run, sent: CreateCommand): Promise<void> {
  const first = run.creating === undefined;
  run.creating = sent;
  const result: Result = await run.ports.board.submit(sent).catch((error: unknown) => {
    if (error instanceof NotSent && first) delete run.creating;
    throw error;
  });
  const { commandId, ...command } = sent;
  if (isStoredResult(result) && result.status !== "unknown" && (first || commandIdSpent(result))) delete run.creating;
  settle(run.ids, command, result);
  run.task = { taskId: doneBy(result), projectId: sent.scope.project };
}

async function send({ ports, ids }: Run, step: StepId, task: TaskSeen, input?: unknown): Promise<void> {
  const command = stepCommand(step, task.target, input);
  const draft: StepCommand = { commandId: ids.of(command), ...command };
  const sent = await ports.steps.submit(draft, { current: () => task.target.rev, reload: () => {} });
  if (sent.kind === "not_sent") stopAt({ kind: "notSent" });
  const { result } = sent as { readonly result: Result };
  settle(ids, command, result);
  doneBy(result);
}

async function assign(run: Run, seen: Seen): Promise<void> {
  const options = await run.ports.board.assignOptions(run.task!.taskId);
  const pair = options.find((one) => one.profileRevisionId === seen.agent?.publishedRevId) ?? stopAt({ kind: "noPair" });
  await send(run, "assign", seen.task!, { profile_revision_id: pair.profileRevisionId, assignee_node_id: pair.nodeId, assignee_host_id: pair.hostId });
}

const PERFORM: Readonly<Record<QuickStep, (run: Run, seen: Seen) => Promise<void>>> = {
  bind, campaign, create,
  role: ({ ports, ids, own }) => makeRole(ports, ids, own),
  agent: ({ ports, ids, own, input }, { role }) => makeAgent(ports, ids, own, role!.roleId, input.launch),
  publish: ({ ports, ids }, { agent }) => publishAgent(ports, ids, agent!),
  analyze: (run, seen) => send(run, "analyze", seen.task!), ready: (run, seen) => send(run, "ready", seen.task!),
  assign, start: (run, seen) => send(run, "launch", seen.task!),
};

/** What a throw of a port says: nothing was sent, or there is no answer. */
const failureOf = (error: unknown): Failure =>
  error instanceof Stopped ? error.failure : { kind: error instanceof NotSent ? "notSent" : "lost" };

/** One step after another until nothing is left; each is done once, and the reads must show it. */
async function walk(run: Run, say: (step: QuickStep) => void): Promise<void> {
  if (run.creating !== undefined) {
    say("create");
    await sendCreate(run, run.creating);
  }
  const made = new Set<QuickStep>();
  for (;;) {
    const seen = await read(run);
    const [step] = remaining(factsOf(seen), run.input.launch);
    if (step === undefined) return;
    say(step);
    if (made.has(step)) stopAt({ kind: "stuck" });
    await PERFORM[step](run, seen);
    made.add(step);
  }
}

const createdOf = ({ task, creating }: Run): "yes" | "maybe" | null =>
  task !== undefined ? "yes" : creating !== undefined ? "maybe" : null;

/** The draft with the project and the executor not picked. */
export function unpicked(draft: QuickDraft): QuickDraft {
  const { bbProjectId: _project, profileId: _executor, ...rest } = draft;
  return rest;
}

/** Of a window left without a text the picks are dropped. */
function withoutPicks(draft: QuickDraft): QuickDraft {
  return (draft.text ?? "").trim() !== "" ? draft : unpicked(draft);
}

/** The task exists: what was typed for it is not offered again. */
function draftAfter(state: QuickState, draft: QuickDraft): QuickDraft {
  if (state.kind !== "stopped" || state.task === null) return draft;
  // A chat input still holds the text: the draft remembers where it went.
  const { from, chat } = draft;
  return from === undefined ? {} : { from, task: state.task, ...(chat === undefined ? {} : { chat }) };
}

function createQuickStart(ports: QuickPorts): QuickStart {
  let state: QuickState = { kind: "idle" };
  let run: Run | undefined;
  let draft: QuickDraft = {};
  const { ids, own } = ports.memory ?? createQuickMemory();
  const listeners = new Set<() => void>();
  const set = (next: QuickState): QuickState => {
    state = next;
    for (const listener of [...listeners]) listener();
    return next;
  };
  async function go(current: Run): Promise<QuickState> {
    const { input } = current;
    let at: QuickStep | null = null;
    set({ kind: "running", input, step: at });
    try {
      await walk(current, (step) => {
        at = step;
        set({ kind: "running", input, step });
      });
      draft = {};
      return set({ kind: "done", input, task: current.task! });
    } catch (error) {
      return set({ kind: "stopped", input, step: at, failure: failureOf(error), created: createdOf(current), task: current.task ?? null });
    }
  }
  return {
    draft: () => draft,
    keep: (patch) => void (draft = { ...draft, ...patch }),
    replace: (next) => void (draft = next),
    planned: () => plannedExecutor(ports, own),
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async run(input) {
      if (state.kind === "running") return state;
      run = { ports, input, ids, own };
      return go(run);
    },
    async resume(input) {
      if (state.kind !== "stopped" || run === undefined) return state;
      if (state.created === null && input !== undefined) run.input = input;
      return go(run);
    },
    drop() {
      if (state.kind === "running") return;
      draft = draftAfter(state, draft);
      run = undefined;
      set({ kind: "idle" });
    },
    closed() {
      if (state.kind === "idle") draft = withoutPicks(draft);
    },
  };
}

const runs = new WeakMap<QuickPorts, Map<string, QuickStart>>();

/**
 * Kept per ports and place, above the window: closing it does not forget a run that stopped half way. `place` — the board,
 * or one chat input: each has its own text.
 */
export function quickStartOf(ports: QuickPorts, place = "board"): QuickStart {
  const places = runs.get(ports) ?? new Map<string, QuickStart>();
  runs.set(ports, places);
  const quick = places.get(place) ?? createQuickStart(ports);
  places.set(place, quick);
  return quick;
}
