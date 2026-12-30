// T1550, D1184: окно «Новая задача» — одно поле «Что сделать», проект BB, исполнитель, «Запустить» и «Только создать».
// Всё остальное делает цепочка `s1/quick-start.ts`; окно говорит, на каком она шаге и что делать, если остановилась.
import { useContext, useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { AgentView } from "../../core/application/view/roster-read.ts";
import type { BbProjectCandidate, ProjectsSnapshot, QuickPorts } from "../ports.ts";
import { canReport, executorProviderName } from "../kit/executor-model.tsx";
import { executorAdvice, ExecutorLink } from "../s1/executor-advice.tsx";
import { refusalReason } from "../refusal-text.ts";
import { repoRefusalText } from "../i18n/ru/repo-refusal.ts";
import { nameOf, rosterT } from "../roster/text.ts";
import { EXECUTOR_DEPARTMENT, executorProviders, fitsLaunch, knownExecutor, type PlannedExecutor } from "../s1/quick-executor.ts";
import { quickStartOf, type Failure, type QuickDraft, type QuickInput, type QuickStart, type QuickState, type QuickStep, type TaskRef } from "../s1/quick-start.ts";
import { s1T } from "../s1/text.ts";
import type { BoardTranslator } from "./card.tsx";
import { DialogFrame } from "./dialog.tsx";

import { LAST, QuickProject, rankedProjects, rememberProject } from "./quick-project.tsx";

/** Where the window was opened from: the Imperium project of the board, the BB project of the chat. */
export interface QuickPrefer {
  readonly board?: string | null | undefined;
  readonly chat?: string | null | undefined;
}

interface BlockedChoice {
  readonly agent: AgentView;
  readonly note: string;
  readonly settings: boolean;
}

interface Choices {
  readonly projects: ReturnType<typeof rankedProjects>;
  readonly agents: readonly AgentView[];
  readonly defaultId: string;
  readonly unavailable: readonly BlockedChoice[];
  /** What would be created; null: somebody is published, or it is not read. */
  readonly planned: PlannedExecutor | null;
}

const disabledProvider = (provider: string): string =>
  rosterT("roster.model.disabled", { provider: executorProviderName(provider) });

function blockedChoice(agent: AgentView, read: boolean): BlockedChoice {
  const provider = agent.current?.model.providerId ?? "";
  if (!canReport(provider)) return { agent, note: rosterT("roster.model.blocked"), settings: false };
  return { agent, note: read ? disabledProvider(provider) : rosterT("roster.model.unknown"), settings: true };
}

/** Bound here by the name of the project; the rest of BB of this computer, to be bound. */
function projectsOf(t: BoardTranslator, { nodes, projects }: ProjectsSnapshot, found: readonly BbProjectCandidate[]) {
  const own = nodes.find((node) => node.local)?.nodeId;
  const bound = projects.flatMap(({ projectId, name, bindings }) =>
    bindings.filter((b) => b.state === "active" && b.nodeId === own).map((b) => ({ id: b.bbProjectId, name, label: name, projectId })));
  return rankedProjects([...bound, ...found.map(({ bbProjectId, name }) => ({ id: bbProjectId, name, label: t("board.quick.projectNew", { name }) }))]);
}

/**
 * null: not read yet. Read again after a stop: what was chosen may be gone. A read that fails leaves its list empty: the
 * chain says why it cannot go on.
 */
function useChoices(t: BoardTranslator, ports: QuickPorts, quick: QuickStart, stopped: boolean): Choices | null {
  const [choices, setChoices] = useState<Choices | null>(null);
  useEffect(() => {
    let asked = true;
    const projects = Promise.all([ports.projects.list(), ports.projects.candidates()]).then(([list, found]) => projectsOf(t, list, found), () => []);
    const executors = Promise.all([ports.roster.agents().catch(() => []), executorProviders(ports).catch(() => null)]).then(async ([all, allowed]) => {
      const agents: AgentView[] = [];
      const unavailable: BlockedChoice[] = [];
      for (const agent of all) {
        if (agent.archived || agent.publishedRevId === null) continue;
        if (fitsLaunch(agent, allowed ?? [])) agents.push(agent);
        else unavailable.push(blockedChoice(agent, allowed !== null));
      }
      const defaultId = agents.find((agent) => knownExecutor(agent, allowed ?? []))?.profileId ?? "";
      const planned = defaultId ? null : await quick.planned().catch(() => null);
      return { agents, unavailable, planned, defaultId };
    });
    void Promise.all([projects, executors]).then(([items, choices]) => {
      if (asked) setChoices({ projects: items, ...choices });
    });
    return () => { asked = false; };
  }, [t, ports, quick, stopped]);
  return choices;
}

/** Refusals of the chain that get their own words: why, and what the owner does about it. */
const WHY: Readonly<Record<string, "repo" | "repoMismatch" | "boundElsewhere" | "node" | "name" | "busy">> = {
  repo_facts_unavailable: "repo", repo_facts_stale: "repo", repo_identity_unavailable: "repo", project_anchor_invalid: "repo",
  repo_mismatch: "repoMismatch", binding_bound_elsewhere: "boundElsewhere", node_not_admitted: "node", node_not_bindable: "node",
  node_state_conflict: "node", project_name_invalid: "name", project_busy: "busy",
};

/** Of a task that exists the fields are closed: the words name only what can still be done. */
function whyKind(t: BoardTranslator, kind: Exclude<Failure["kind"], "refused">, made: boolean): string {
  if (made && (kind === "noProject" || kind === "executorGone")) return t(`board.quick.why.${kind}Made`);
  return t(`board.quick.why.${kind}`);
}

/** `unasked` — the node admits itself: there is no admission to send the owner to (D1193). */
function whyOf(t: BoardTranslator, failure: Failure, made: boolean, unasked: boolean): string {
  if (failure.kind !== "refused") return whyKind(t, failure.kind, made);
  const { code, params } = failure;
  const git = repoRefusalText(params["reason"], params);
  if (git !== undefined) return git;
  if (code === "executor_not_attested") return executorAdvice(params["provider"]);
  if (code === "brief_too_large") return t("board.quick.why.briefTooLarge", { length: String(params["length"]), limit: String(params["limit"]) });
  const own = WHY[code];
  if (own !== undefined) return t(own === "node" && unasked ? "board.quick.why.nodeNotReady" : `board.quick.why.${own}`);
  return refusalReason(s1T, { code, i18n_key: `error.${code}`, params, retryable: true }, t("board.quick.why.other", { code }));
}

const stepName = (t: BoardTranslator, step: QuickStep | null): string => t(`board.quick.step.${step ?? "read"}`);

type OpenTask = (task: TaskRef) => void;

/** «Открыть в Империуме», where the window is not already there. */
export function OpenInImperium({ t, task, onOpenTask }: { readonly t: BoardTranslator; readonly task: TaskRef; readonly onOpenTask: OpenTask }) {
  return <button type="button" data-part="link" onClick={() => onOpenTask(task)}>{t("board.quick.open")}</button>;
}

function LaunchSettingsLink({ onClose }: { readonly onClose: () => void }) {
  const open = useContext(ExecutorLink);
  if (!open) return null;
  return <button type="button" data-part="link" onClick={() => { onClose(); open({ kind: "launch" }); }}>
    {rosterT("roster.model.launch")}
  </button>;
}

function stoppedNote(t: BoardTranslator, state: Extract<QuickState, { kind: "stopped" }>, unasked: boolean) {
  const { failure } = state;
  const provider = failure.kind === "refused" && failure.code === "executor_not_attested" ? failure.params["provider"] : null;
  if (typeof provider === "string" && canReport(provider)) {
    return { reason: disabledProvider(provider), settings: true, onCard: false };
  }
  const onCard = state.task !== null && typeof provider === "string" && provider !== "";
  const reason = onCard ? rosterT("roster.model.quickStopped") : whyOf(t, failure, state.created !== null, unasked);
  return { reason, settings: false, onCard };
}

function Status({ t, state, onOpenTask, onClose }: {
  readonly t: BoardTranslator;
  readonly state: QuickState;
  readonly onOpenTask: OpenTask | undefined;
  readonly onClose: () => void;
}) {
  const unasked = useConfirmFree();
  if (state.kind === "running") return <p role="status">{t("board.quick.running", { step: stepName(t, state.step) })}</p>;
  if (state.kind !== "stopped") return null;
  const { reason, settings, onCard } = stoppedNote(t, state, unasked);
  return (
    <>
      <p role="alert">{t("board.quick.stopped", { step: stepName(t, state.step), reason })}</p>
      {settings && <LaunchSettingsLink onClose={onClose} />}
      {onCard || state.created === null ? null : <p data-part="locked">{t(`board.quick.locked.${state.created}`)}</p>}
      {state.task === null || onOpenTask === undefined ? null : <OpenInImperium t={t} task={state.task} onOpenTask={onOpenTask} />}
    </>
  );
}

/** The project of the chat is not one of this computer: said, so the choice below is noticed. */
function ChatProjectNote({ t, choices, chat }: { readonly t: BoardTranslator; readonly choices: Choices; readonly chat: QuickPrefer["chat"] }) {
  const missing = typeof chat === "string" && !choices.projects.some((one) => one.id === chat);
  return missing ? <p data-part="chat-project">{t("board.quick.chatProjectMissing")}</p> : null;
}

/** One line: what «a new executor» is and what it gets. */
function Creates({ t, planned: { name, rights } }: { readonly t: BoardTranslator; readonly planned: PlannedExecutor }) {
  return (
    <details>
      <summary>{t("board.quick.more")}</summary>
      <p data-part="creates">
        {t("board.quick.creates", {
          name, department: nameOf(rosterT, "department", EXECUTOR_DEPARTMENT),
          rights: rights.map((right) => nameOf(rosterT, "right", right)).join(", "),
          tools: [rosterT("roster.tool.report"), rosterT("roster.tool.handoff")].join(", "),
        })}
      </p>
    </details>
  );
}

/** The first of the wanted that is in the list, else the first of the list. */
const listedFirst = (list: readonly string[], ...wanted: (string | null | undefined)[]): string =>
  wanted.find((id): id is string => typeof id === "string" && list.includes(id)) ?? list[0] ?? "";

/** The order of the default: the project open on the board, the one of the chat, the last one used. */
function defaultOrder(projects: ReturnType<typeof rankedProjects>, { board, chat }: QuickPrefer): (string | null | undefined)[] {
  const open = projects.find((one) => one.projectId !== undefined && one.projectId === board)?.id;
  return [open, chat, window.localStorage.getItem(LAST)];
}

/** The input of the run that is on its way or stopped. */
const runInput = (state: QuickState): Partial<QuickInput> => (state.kind === "running" || state.kind === "stopped" ? state.input : {});

/** No field is changed while a run is on its way, or once its task may exist. */
const isLocked = (state: QuickState): boolean => state.kind === "running" || (state.kind === "stopped" && state.created !== null);

/** What the fields show: of a run whose input is closed — its values; else what is typed and picked, then the defaults. */
function shownValues(state: QuickState, draft: QuickDraft, choices: Choices | null, prefer: QuickPrefer) {
  const input = runInput(state);
  const locked = isLocked(state);
  const typed: QuickDraft = locked ? {} : draft;
  const projects = choices?.projects ?? [];
  const agents = (choices?.agents ?? []).map((one) => one.profileId);
  const preferred = typed.bbProjectId ?? input.bbProjectId;
  const project = preferred !== undefined
    ? (projects.some(one => one.id === preferred) ? preferred : "")
    : listedFirst(["", ...projects.map(one => one.id)], ...defaultOrder(projects, prefer));
  return {
    locked, project,
    text: typed.text ?? input.text ?? "",
    executor: listedFirst([choices?.defaultId ?? "", ...agents], typed.profileId, input.profileId),
    /** Named on the button while the owner has not picked it himself. */
    unpicked: typed.bbProjectId === undefined ? projects.find((one) => one.id === project)?.name : undefined,
  };
}

function useValues(quick: QuickStart, state: QuickState, choices: Choices | null, prefer: QuickPrefer) {
  const [draft, setDraft] = useState(quick.draft);
  return {
    ...shownValues(state, draft, choices, prefer),
    keep(patch: QuickDraft) {
      quick.keep(patch);
      setDraft(quick.draft());
    },
    /** «Оставить как есть»: the text stays while there is no task. */
    leave() {
      quick.drop();
      setDraft(quick.draft());
    },
  };
}
type Values = ReturnType<typeof useValues>;

function Fields({ t, choices, values, onClose }: {
  readonly t: BoardTranslator;
  readonly choices: Choices;
  readonly values: Values;
  readonly onClose: () => void;
}) {
  return (
    <>
      <QuickProject t={t} projects={choices.projects} value={values.project} locked={values.locked}
        choose={bbProjectId => values.keep({ bbProjectId })} />
      {choices.projects.length === 0 && !values.locked ? <p role="alert">{t("board.quick.noProjects")}</p> : null}
      <label data-part="field">
        {t("board.quick.executor")}
        <select name="executor" value={values.executor} disabled={values.locked} onChange={(event) => values.keep({ profileId: event.target.value })}>
          {!choices.defaultId ? <option value="">{t("board.quick.executorNew")}</option> : null}
          {choices.agents.map((one) => <option key={one.profileId} value={one.profileId}>{one.name}</option>)}
          {choices.unavailable.map(({ agent, note }) => <option disabled key={agent.profileId} value={agent.profileId}>{agent.name} · {note}</option>)}
        </select>
      </label>
      {!values.locked && choices.unavailable.some((one) => one.settings) && <LaunchSettingsLink onClose={onClose} />}
      {values.executor || choices.planned === null || values.locked ? null : <Creates t={t} planned={choices.planned} />}
    </>
  );
}

function Buttons({ t, stopped, complete, unpicked, onClose, onLeave, onResume, onCreate }: {
  readonly t: BoardTranslator;
  readonly stopped: boolean;
  /** There is something to send. */
  readonly complete: boolean;
  readonly unpicked: string | undefined;
  readonly onClose: () => void;
  readonly onLeave: () => void;
  readonly onResume: () => void;
  readonly onCreate: () => void;
}) {
  return (
    <div data-part="actions">
      <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
      {stopped ? (
        <>
          <button type="button" onClick={onLeave}>{t("board.quick.leave")}</button>
          <button type="button" aria-disabled={!complete} onClick={onResume}>{t("board.quick.resume")}</button>
        </>
      ) : (
        <>
          {/* aria-disabled, not disabled: a disabled button would drop the focus. */}
          <button type="button" aria-disabled={!complete} onClick={onCreate}>{t("board.quick.only")}</button>
          <button type="submit" data-primary aria-disabled={!complete}>
            {unpicked === undefined ? t("board.quick.launch") : t("board.quick.launchIn", { project: unpicked })}
          </button>
        </>
      )}
    </div>
  );
}

interface BodyProps {
  readonly t: BoardTranslator;
  readonly ports: QuickPorts;
  /** The run of this place: the board, or one chat input. */
  readonly quick: QuickStart;
  readonly prefer?: QuickPrefer;
  readonly onClose: () => void;
  /** The chain has come to its end; the run is still there until the window drops it. */
  readonly onDone: (done: Extract<QuickState, { kind: "done" }>) => void;
  readonly onOpenTask?: OpenTask;
}

/** The form itself, the same in the window of the board and in the popup of the chat. */
export function QuickBody({ t, ports, quick, prefer = {}, onClose, onDone, onOpenTask }: BodyProps) {
  const state = useSyncExternalStore(quick.subscribe, quick.state);
  const choices = useChoices(t, ports, quick, state.kind === "stopped");
  useEffect(() => () => quick.closed(), [quick]);
  const values = useValues(quick, state, choices, prefer);
  const complete = values.locked ? state.kind === "stopped" : choices !== null && values.text.trim() !== "" && values.project !== "";
  const settle = (next: QuickState) => {
    if (next.kind === "done") onDone(next);
  };
  const input = (launch: boolean): QuickInput => {
    rememberProject(values.project);
    return { text: values.text, bbProjectId: values.project, profileId: values.executor === "" ? null : values.executor, launch };
  };
  const start = (launch: boolean) => {
    if (complete && (state.kind === "idle" || state.kind === "done")) void quick.run(input(launch)).then(settle);
  };
  const resume = () => {
    if (complete && state.kind === "stopped") void quick.resume(input(state.input.launch)).then(settle);
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    start(true);
  };
  return (
    <form onSubmit={onSubmit}>
      <label data-part="field">
        {t("board.quick.text")}
        <textarea name="text" rows={5} value={values.text} readOnly={values.locked} onChange={(event) => values.keep({ text: event.target.value })} />
      </label>
      {choices === null ? <p role="status">{t("common.loading")}</p> : (
        <>
          {values.locked ? null : <ChatProjectNote t={t} choices={choices} chat={prefer.chat} />}
          <Fields t={t} choices={choices} values={values} onClose={onClose} />
        </>
      )}
      <Status t={t} state={state} onOpenTask={onOpenTask} onClose={onClose} />
      <Buttons t={t} stopped={state.kind === "stopped"} complete={complete} unpicked={values.unpicked}
        onClose={onClose} onLeave={values.leave} onResume={resume} onCreate={() => start(false)} />
    </form>
  );
}

export function QuickForm({ t, ports, prefer = {}, onClose, onDone }: {
  readonly t: BoardTranslator;
  readonly ports: QuickPorts;
  readonly prefer?: QuickPrefer;
  readonly onClose: () => void;
  readonly onDone: (launched: boolean) => void;
}) {
  const quick = quickStartOf(ports);
  return (
    <DialogFrame title={t("board.form.create")} onClose={onClose}>
      <QuickBody t={t} ports={ports} quick={quick} prefer={prefer} onClose={onClose}
        onDone={(done) => {
          quick.drop();
          onDone(done.input.launch);
        }} />
    </DialogFrame>
  );
}
