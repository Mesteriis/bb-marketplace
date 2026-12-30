// The form of a task (P4-05): a new one in a campaign, or a change of the title. It sends only what was changed, and
// keeps what was typed through every answer but «ok».
import { useId, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import type { BoardTask, CreateTarget } from "../ports.ts";
import type { UiStore } from "../state/view-state.ts";
import { CREATE, type BoardCommands, type Draft, type Request, type Tracked } from "./board-commands.ts";
import type { BoardTranslator } from "./card.tsx";
import { DialogFrame } from "./dialog.tsx";
import { FormReport, useSubmission } from "./outcome.tsx";

/** A current value of the «kind of work» dictionary (D372); P4-12b gives the form the list. */
export interface WorkTypeChoice {
  readonly key: string;
  readonly title: string;
}

export type Subject =
  /** `saved`: the creation whose values the window starts with. */
  | { readonly kind: "create"; readonly targets: readonly CreateTarget[]; readonly projectId: string | null; readonly saved?: Tracked | undefined }
  /** `opened`: the row when the window opened; `current`: the row now. */
  | { readonly kind: "edit"; readonly opened: BoardTask; readonly current: BoardTask };

interface Values {
  readonly title: string;
  /** The campaign by its identifiers, not by its place in a list that changes; empty: none. */
  readonly target: string;
  readonly workType: string;
}

const targetKey = (target: CreateTarget): string => `${target.projectId}\n${target.campaignId}`;

const workTypeOf = ({ workType }: Values): Record<string, string> => (workType === "" ? {} : { work_type: workType });

function creation(subject: Extract<Subject, { kind: "create" }>, values: Values): Draft | null {
  const target = subject.targets.find((one) => targetKey(one) === values.target);
  const title = values.title.trim();
  if (target === undefined || title === "") return null;
  return { name: "task.create", scope: { project: target.projectId, campaign: target.campaignId }, payload: { title, project_id: target.projectId, ...workTypeOf(values) } };
}

/** Only changed fields; none changed: nothing to send, the server would refuse an empty change. */
function change(base: BoardTask, values: Values): Draft | null {
  const title = values.title.trim();
  if (title === "") return null;
  const payload = { ...(title === base.title ? {} : { title }), ...workTypeOf(values) };
  if (Object.keys(payload).length === 0) return null;
  return { name: "task.update", scope: { task: base.taskId }, expectedRev: base.rev, payload };
}

function requestOf(subject: Subject, command: Draft, store: UiStore): Request {
  const { connection: link, reconnects } = store.get();
  if (subject.kind === "create") return { key: CREATE, command, row: null, link, reconnects };
  const { title } = command.payload;
  return {
    key: subject.opened.taskId, command, row: subject.current, link, reconnects,
    apply: (task) => (task === null || title === undefined ? task : { ...task, title }),
  };
}

/** Another has changed the task since the base: said in the window, taken only when the owner asks for it. */
export function Fresh({ t, text, onTake }: { readonly t: BoardTranslator; readonly text: string; readonly onTake: () => void }) {
  return (
    <div data-part="fresh" role="status">
      <p>{text}</p>
      <button type="button" onClick={onTake}>{t("board.form.takeFresh")}</button>
    </div>
  );
}

const preselected = (subject: Extract<Subject, { kind: "create" }>): string => {
  const target = subject.targets.find((one) => one.projectId === subject.projectId) ?? subject.targets[0];
  return target === undefined ? "" : targetKey(target);
};

/** What the window starts with: the task's title, or the values of a creation that is not confirmed yet. */
function initialValues(subject: Subject): Values {
  if (subject.kind === "edit") return { title: subject.opened.title, target: "", workType: "" };
  const saved = subject.saved?.command;
  if (saved === undefined || !("campaign" in saved.scope)) return { title: "", target: preselected(subject), workType: "" };
  const { project, campaign } = saved.scope;
  return { title: saved.payload["title"] ?? "", target: `${project}\n${campaign}`, workType: saved.payload["work_type"] ?? "" };
}

/** A creation that did not succeed is still said in the window that starts with its values. */
const saidOf = (subject: Subject): Tracked | undefined => {
  const saved = subject.kind === "create" ? subject.saved : undefined;
  return saved?.verdict === "unconfirmed" || saved?.verdict === "refused" ? saved : undefined;
};

/** The command this window has to hear out: one already on its way when it opened. */
const awaitedOf = (subject: Subject) => (subject.kind === "create" && subject.saved?.verdict === "sending" ? subject.saved.command : null);

function WorkTypeField({ t, choices, value, refused, onChange }: {
  readonly t: BoardTranslator;
  readonly choices: readonly WorkTypeChoice[];
  readonly value: string;
  readonly refused: boolean;
  readonly onChange: (value: string) => void;
}) {
  const note = useId();
  return (
    <div data-part="field">
      <label data-part="field">
        {t("board.form.workType")}
        <select name="work_type" value={value} aria-invalid={refused} aria-describedby={refused ? note : undefined} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t("board.form.workTypeNone")}</option>
          {choices.map(({ key, title }) => <option key={key} value={key}>{title}</option>)}
        </select>
      </label>
      {refused ? <p id={note} role="alert">{t("board.form.workTypeUnknown")}</p> : null}
    </div>
  );
}

/** The campaign a new task goes to. */
function TargetField({ t, targets, value, onChange }: {
  readonly t: BoardTranslator;
  readonly targets: readonly CreateTarget[];
  readonly value: string;
  readonly onChange: (key: string) => void;
}) {
  const listed = targets.some((target) => targetKey(target) === value);
  return (
    <label data-part="field">
      {t("board.form.target")}
      <select name="target" value={listed ? value : ""} onChange={(event) => onChange(event.target.value)}>
        {listed ? null : <option value="">{t("board.form.targetNone")}</option>}
        {targets.map((target) => (
          <option key={targetKey(target)} value={targetKey(target)}>{t("board.form.targetOption", { project: target.projectName, campaign: target.campaignTitle })}</option>
        ))}
      </select>
    </label>
  );
}

/** The row an edit is made against: the one seen at opening, until the owner takes a fresh one. */
function useBase(subject: Subject, busy: boolean, setValues: Dispatch<SetStateAction<Values>>) {
  const [base, setBase] = useState(subject.kind === "edit" ? subject.opened : undefined);
  const stale = subject.kind === "edit" && subject.current.rev > base!.rev && !busy ? subject.current : undefined;
  /** A title the owner has not touched is the fresh one too. */
  const take = (fresh: BoardTask) => {
    setValues((old) => (old.title === base!.title ? { ...old, title: fresh.title } : old));
    setBase(fresh);
  };
  return { base, stale, take };
}

export function TaskForm({ t, store, commands, subject, workTypes, onClose, onDone }: {
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly commands: BoardCommands;
  readonly subject: Subject;
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [values, setValues] = useState<Values>(() => initialValues(subject));
  const submission = useSubmission(commands, subject.kind === "edit" ? subject.opened.taskId : CREATE, onDone, awaitedOf(subject));
  const { base, stale, take } = useBase(subject, submission.busy, setValues);
  const command = subject.kind === "create" ? creation(subject, values) : change(base!, values);
  const ready = command !== null && !submission.busy;
  const set = (patch: Partial<Values>) => setValues((old) => ({ ...old, ...patch }));
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) submission.send(requestOf(subject, command, store));
  };
  const shown = submission.shown ?? saidOf(subject);
  const badType = shown?.error?.code === "work_type_unknown";
  const title = subject.kind === "create" ? t("board.form.create") : t("board.form.edit", { id: subject.opened.taskId });
  return (
    <DialogFrame title={title} onClose={onClose}>
      <form onSubmit={onSubmit}>
        <label data-part="field">
          {t("board.form.title")}
          <input name="title" value={values.title} autoComplete="off" onChange={(event) => set({ title: event.target.value })} />
        </label>
        {subject.kind !== "create" ? null : <TargetField t={t} targets={subject.targets} value={values.target} onChange={(target) => set({ target })} />}
        {workTypes === undefined ? null : <WorkTypeField t={t} choices={workTypes} value={values.workType} refused={badType} onChange={(workType) => set({ workType })} />}
        {stale === undefined ? null : <Fresh t={t} text={t("board.form.fresh", { title: stale.title })} onTake={() => take(stale)} />}
        <FormReport t={t} shown={shown} offline={submission.offline} />
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          {/* aria-disabled, not disabled: a disabled button would drop the focus. */}
          <button type="submit" aria-disabled={!ready}>{t(subject.kind === "create" ? "board.create" : "common.save")}</button>
        </div>
      </form>
    </DialogFrame>
  );
}
