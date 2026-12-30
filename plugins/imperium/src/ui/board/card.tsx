// One card of the board (card P4-04; screens.md §3.1, §3.5) and the string catalogue shared by the board's parts.
// The label comes from `statusLabel`; the card adds no label rules of its own.
import { waitingOf } from "../s1/task-facts.ts";
import { WaitingLine } from "./waiting.tsx";
import { useId, type ReactNode } from "react";
import type { BoardKey } from "../../core/i18n/keys/board.ts";
import { AVAILABILITIES, BLOCK_REASONS, EXECUTION_STATES, PHASES, type StatusKey } from "../../core/i18n/keys/status.ts";
import { formatDate } from "../i18n/format.ts";
import { BOARD_RU } from "../i18n/ru/board.ts";
import { ru } from "../i18n/ru.ts";
import { statusLabel } from "../i18n/status-label.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";
import type { BoardTask, ServerNode } from "../ports.ts";
import type { ShellKey } from "../shell/i18n.ts";
import { confirmedAtLabel } from "../state/connection.ts";
import { standingOf } from "./lanes.ts";
import { stageOf } from "./stage-config.ts";

export type BoardTextKey = BoardKey | StatusKey | ShellKey;
export type BoardTranslator = Translator<BoardTextKey>;

// Until the integrator adds the `board` area to the aggregators, the board merges it itself.
function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const boardT: BoardTranslator = createTranslator({ ...ru, ...BOARD_RU }, { strict: underTest() });

const EVENTS = ["task.create", "task.update", "task.transition", "task.assign", "task.pause", "task.resume", "task.cancel", "task.archive"] as const;

const LINKS = ["up", "degraded", "down", "unknown"] as const;

/** The port is typed, but its values come from elsewhere: one outside a dictionary stays a matter of its card. */
const known = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);
const dated = (at: Date): boolean => Number.isFinite(at.getTime());

const assigneeName = (t: BoardTranslator, { assignee }: BoardTask): string =>
  assignee === null ? t("board.unassigned") : assignee.name || t("board.unknown");

/** The reason of a block in words; a foreign model shares its code with an unavailable one and is told apart. */
function blockText(t: BoardTranslator, reason: NonNullable<BoardTask["blockReason"]>, attempt: BoardTask["attempt"]): string {
  if (reason === "model_unavailable" && attempt?.modelMismatch === true) return t("board.modelMismatch");
  return known(BLOCK_REASONS, reason) ? t(`status.blockReason.${reason}`) : t("board.unknown");
}

/** What the cards of one drawing share. */
export interface CardLook {
  readonly t: BoardTranslator;
  readonly nodes: ReadonlyMap<string, ServerNode>;
  /** One project is selected: the own stage name is shown, not only hinted. */
  readonly projectBoard: boolean;
  readonly now: number;
  readonly timeZone: string;
}

/** A long text of the owner is the title of its task (T1550): the card shows its first line. */
const firstLine = (title: string): string => title.split("\n", 1)[0]!.trim();

/** An unknown action keeps its machine name to itself. */
function eventText({ t, timeZone }: CardLook, event: BoardTask["lastEvent"]): string {
  const action = EVENTS.find((known) => known === event?.action);
  if (event === null || action === undefined || !dated(event.at)) return t("board.event.none");
  return `${t(`board.event.${action}`)}, ${formatDate(event.at.getTime(), timeZone)}`;
}

/** The link of the attempt's node; a node that is not listed is unknown, a lost one says how old its data is. */
function linkText({ t, nodes, now, timeZone }: CardLook, nodeId: string): string {
  const node = nodes.get(nodeId);
  const state = node?.linkState;
  if (node === undefined || state !== "down") return t(`board.link.${known(LINKS, state) ? state : "unknown"}`);
  const since = node.confirmedAt === null || !dated(node.confirmedAt)
    ? t("board.link.unconfirmed")
    : t("board.link.confirmed", { time: confirmedAtLabel(node.confirmedAt, now, timeZone) });
  return `${t("board.link.down")}, ${since}`;
}

/** What is said of the attempt instead of the word of its state. */
function markOf(t: BoardTranslator, attempt: BoardTask["attempt"]): string | undefined {
  if (attempt?.stopUnproven === true) return t("board.stopUnproven");
  if (attempt?.withdrawn === true) return t("board.withdrawn");
  return attempt?.awaitingAction === true ? t("board.awaitingAction") : undefined;
}

/** State of the current attempt, its number and where it runs. */
function Execution({ look, attempt }: { readonly look: CardLook; readonly attempt: BoardTask["attempt"] }) {
  const { t } = look;
  const executionState = attempt?.executionState ?? "none";
  const readable = known(EXECUTION_STATES, executionState) ? executionState : "unknown";
  const marked = markOf(t, attempt);
  const state = <span data-part="execution">{marked ?? t(`status.execution.${readable}`)}</span>;
  if (attempt === null) return <div data-part="attempt">{state}</div>;
  const text = [t("board.attempt", { number: attempt.attemptNo }), linkText(look, attempt.nodeId)].join(" · ");
  return (
    <div data-part="attempt">
      {state} · {text}
    </div>
  );
}

function accessibleName(look: CardLook, task: BoardTask): string {
  const { t, projectBoard } = look;
  const stage = stageOf(task, projectBoard);
  return t("board.card.label", {
    project: task.project.name,
    title: firstLine(task.title),
    stage: "name" in stage ? stage.name : t(stage.key),
    assignee: assigneeName(t, task),
    block: task.blockReason === null ? t("board.card.noBlock") : blockText(t, task.blockReason, task.attempt),
  });
}

/** Without an automatic check there is nothing to wait for on review (D1184): the label is that of a task ready for acceptance. */
const checksOf = ({ withoutCheck, reviewComplete, evidenceComplete }: BoardTask) =>
  (withoutCheck === true ? { reviewComplete: true, evidenceComplete: true } : { reviewComplete, evidenceComplete });

/** `statusLabel` refuses a value outside its dictionaries; such a task is simply of unknown state. */
function labelOf(t: BoardTranslator, task: BoardTask): string {
  const { phase, availability, blockReason } = task;
  const executionState = task.attempt?.executionState ?? "none";
  const readable = known(PHASES, phase) && known(AVAILABILITIES, availability) && known(EXECUTION_STATES, executionState)
    && (blockReason === null || known(BLOCK_REASONS, blockReason));
  return readable ? statusLabel({ phase, availability, executionState, blockReason, ...checksOf(task) }) : t("status.label.unknown");
}

/** What the card actions add to one card (P4-05). */
export interface CardControls {
  /** The state of the card's command, when it has one. */
  readonly inspect?: ((id: string) => void) | undefined;
  readonly selected?: boolean;
  readonly mark?: string | undefined;
  readonly menu?: ReactNode;
  /** The button of the next step (P4-14). */
  readonly step?: ReactNode;
  /** The window stopped waiting for the outcome of the attempt (D1136). */
  readonly late?: boolean;
}

/** Why the task stands: its block reason and an assignment whose host was not kept (P4-05b (3)). */
function Blocks({ t, task }: { readonly t: BoardTranslator; readonly task: BoardTask }) {
  return (
    <>
      {task.blockReason === null ? null : <span data-part="block">{blockText(t, task.blockReason, task.attempt)}</span>}
      {task.hostLost === true ? <span data-part="block">{t("board.hostLost")}</span> : null}
    </>
  );
}

/** The window stopped reading by itself: of a thread not heard from yet only the way to read again is added (D1147). */
function Late({ t, attempt }: { readonly t: BoardTranslator; readonly attempt: BoardTask["attempt"] }) {
  if (attempt?.awaitingAction) return null;
  return <div data-part="late" role="status">{t("board.outcomeLate")}</div>;
}

export function Card({ look, task, tabbable, onOpen, controls }: {
  readonly look: CardLook;
  readonly task: BoardTask;
  /** The one card of the board that Tab reaches. */
  readonly tabbable: boolean;
  readonly onOpen: (taskId: string) => void;
  readonly controls?: CardControls | undefined;
}) {
  const { t } = look;
  const mark = useId();
  const line = task.availability === "blocked" ? labelOf(t, task) : t(standingOf(task).line);
  const waiting = task.attempt?.executionState === "awaiting_input" ? waitingOf(task.attempt.waiting) : undefined;
  const description = task.title.split("\n", 2)[1]?.trim();
  // The column and the label already name the phase: only a project's own stage name adds to them.
  const stage = stageOf(task, look.projectBoard);
  return (
    <article data-task-id={task.taskId} data-phase={task.phase} aria-current={controls?.selected || undefined} tabIndex={tabbable ? 0 : -1} aria-label={accessibleName(look, task)}
      aria-describedby={controls?.mark === undefined ? undefined : mark} onClick={() => onOpen(task.taskId)}>
      {controls?.menu}
      <span data-part="project-tag">{task.project.name}</span>
      <div data-part="title">{firstLine(task.title)}</div>
      <div data-part="context">
        {description && description.length <= 160 ? description : task.campaign.title}
        {"name" in stage ? <> · <span data-part="stage">{stage.name}</span></> : null}
      </div>
      <div data-part="status">
        <span data-part="label" title={"name" in stage ? undefined : stage.hint}>{line}</span>
        {task.withoutCheck === true && task.phase !== "accepted" ? <span data-part="unchecked">{t("board.withoutCheck")}</span> : null}
        <Blocks t={t} task={task} />
      </div>
      {waiting && <WaitingLine waiting={waiting} />}
      <details data-part="card-info" onClick={(event) => event.stopPropagation()}>
        <summary tabIndex={tabbable ? 0 : -1}>{assigneeName(t, task)}</summary>
        <div>{task.campaign.title} · {labelOf(t, task)}</div>
        <Execution look={look} attempt={task.attempt} />
        <div data-part="event">{eventText(look, task.lastEvent)}</div>
      </details>
      {controls?.late === true ? <Late t={t} attempt={task.attempt} /> : null}
      <div data-part="card-actions">
        {task.phase === "accepted" ? null : controls?.step}
        {controls?.inspect ? (
          <button type="button" data-part="inspect" tabIndex={tabbable ? 0 : -1} aria-haspopup="dialog"
            onClick={(event) => { event.stopPropagation(); controls.inspect?.(task.taskId); }}>
            {t("board.refused.details")}
          </button>
        ) : null}
      </div>
      {controls?.mark === undefined ? null : <div id={mark} data-part="flight">{controls.mark}</div>}
    </article>
  );
}
