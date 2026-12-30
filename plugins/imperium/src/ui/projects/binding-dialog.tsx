// Binding a BB project of this node to a project of the organisation (screens.md §2, card P4-03, D363). The dialog
// only collects identifiers and shows the server's answer: the repository is checked inside project.bind.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { repoRefusalText } from "../i18n/ru/repo-refusal.ts";
import type { Translator } from "../i18n/translator.ts";
import { NotSent } from "../not-sent.ts";
import type { BbProjectCandidate, BindInput, ProjectRow, ProjectsAnswer, ProjectsPort, ServerNode } from "../ports.ts";
import { leaveField } from "../shell/escape.tsx";
import { acceptsAssignments, admissionLabel, projectsT, serverName, type ProjectsKey, type ProjectsTranslator } from "./server-badge.tsx";

interface Target {
  /** A project id, or empty for a new project. */
  readonly target: string;
  readonly newName: string;
}

/** What goes to `bind`; null: the choice is not complete. A detached pair returns only to its former project. */
export function bindInputOf({ target, newName }: Target, candidate: BbProjectCandidate | undefined, projects: readonly ProjectRow[]): BindInput | null {
  if (candidate === undefined) return null;
  const pair = { nodeId: candidate.nodeId, bbProjectId: candidate.bbProjectId };
  if (candidate.previous !== undefined) return { ...pair, projectId: candidate.previous.projectId, expectedRev: candidate.previous.rev };
  if (target === "") {
    const newProjectName = newName.trim();
    return newProjectName === "" ? null : { ...pair, newProjectName, expectedRev: 0 };
  }
  const project = projects.find((p) => p.projectId === target);
  return project === undefined ? null : { ...pair, projectId: project.projectId, expectedRev: project.rev };
}

/** Names alone, except where several projects share one: then node, repository address and BB project are added. */
export function projectLabels(projects: readonly ProjectRow[], nodeName: (nodeId: string) => string): string[] {
  const shared = (name: string) => projects.filter((p) => p.name === name).length > 1;
  return projects.map((p) => {
    if (!shared(p.name)) return p.name;
    const places = p.bindings.map((b) => [nodeName(b.nodeId), b.repository, b.bbProjectId].filter(Boolean).join(" · "));
    return `${p.name} — ${places.join(", ")}`;
  });
}

export interface BindingDialogProps {
  readonly port: ProjectsPort;
  readonly nodes: readonly ServerNode[];
  readonly projects: readonly ProjectRow[];
  /** Set when a lost BB project is replaced: the project of the organisation is fixed. */
  readonly rebind?: string | undefined;
  /** Every answer to `bind`, also one that comes after the dialog was closed. */
  readonly onAnswer: () => void;
  readonly onClose: () => void;
  readonly t?: ProjectsTranslator;
}

type Refusal = Extract<ProjectsAnswer, { ok: false }>["error"];

type Step =
  | { readonly kind: "choosing" }
  | { readonly kind: "sending" }
  /** The outcome is unknown: until the owner changes the choice, a repeat is this same command. */
  | { readonly kind: "failed"; readonly sent: BindInput }
  | { readonly kind: "refused"; readonly error: Refusal };

const CHOOSING: Step = { kind: "choosing" };

type Candidates = { readonly list?: readonly BbProjectCandidate[]; readonly failed?: true };

/** Read on opening and again after every refusal, so that the next attempt carries the current versions. */
function useCandidates(port: ProjectsPort) {
  const [state, setState] = useState<Candidates>({});
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    let current = true;
    port.candidates().then(
      (list) => { if (current) setState({ list }); },
      () => { if (current) setState({ failed: true }); },
    );
    return () => { current = false; };
  }, [port, refusals]);
  return { ...state, reread: () => setRefusals((n) => n + 1) };
}

/** BB projects of this node that this dialog may bind; undefined while unknown. */
function offeredOf({ list }: Candidates, own: ServerNode | undefined, rebind: string | undefined) {
  const fits = (c: BbProjectCandidate) =>
    c.nodeId === own?.nodeId && (rebind === undefined || c.previous === undefined || c.previous.projectId === rebind);
  return list?.filter(fits);
}

interface Picked extends Target {
  /** The BB project once chosen or sent: it never moves by itself, also when the list no longer has it (D1057). */
  readonly candidate?: BbProjectCandidate;
}

/** The chosen one as the list has it now, else as it was; before any choice, the first. */
function chosenOf(offered: readonly BbProjectCandidate[] | undefined, chosen: BbProjectCandidate | undefined) {
  return chosen === undefined ? offered?.[0] : (offered?.find((c) => c.bbProjectId === chosen.bbProjectId) ?? chosen);
}

/** The project of the organisation that already holds this BB project of the own node. */
function holderOf(projects: readonly ProjectRow[], candidate: BbProjectCandidate | undefined): ProjectRow | undefined {
  if (candidate === undefined) return undefined;
  const { nodeId, bbProjectId } = candidate;
  return projects.find((p) => p.bindings.some((b) => b.state === "active" && b.nodeId === nodeId && b.bbProjectId === bbProjectId));
}

/** A repeat that did not leave keeps its command, unless the state has moved on. */
const unsentOf = (step: Step, error: NotSent): Step => (step.kind === "failed" && error.reason !== "changed" ? step : CHOOSING);

/** The choice, the one command in flight and its answer. */
function useBinding({ port, nodes, projects, rebind, onAnswer, onClose }: BindingDialogProps, candidates: ReturnType<typeof useCandidates>) {
  const own = nodes.find((n) => n.local);
  const offered = offeredOf(candidates, own, rebind);
  const [picked, setPicked] = useState<Picked>({ target: rebind ?? "", newName: "" });
  const [step, setStep] = useState<Step>(CHOOSING);
  const candidate = chosenOf(offered, picked.candidate);
  const choice = { ...picked, target: candidate?.previous?.projectId ?? picked.target };
  const admitted = own !== undefined && acceptsAssignments(own);
  const sending = step.kind === "sending";
  // Said instead of a repeat: the pair is taken, by the command whose answer was lost or by another.
  const holder = sending ? undefined : holderOf(projects, picked.candidate);
  const input = !admitted || holder !== undefined ? null : step.kind === "failed" ? step.sent : bindInputOf(choice, candidate, projects);
  // A closed dialog no longer changes anything on screen; its answer only re-reads the list.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const change = (patch: Partial<typeof picked>) => {
    if (sending) return;
    setPicked({ ...picked, ...patch });
    setStep(CHOOSING);
  };
  const settle = (next: Step | "bound") => {
    onAnswer();
    if (!open.current) return;
    if (next === "bound") return onClose();
    candidates.reread();
    setStep(next);
  };
  const confirm = () => {
    if (input === null || sending) return;
    setPicked({ ...picked, ...(candidate === undefined ? {} : { candidate }) });
    setStep({ kind: "sending" });
    port.bind(input).then(
      (answer) => settle(answer.ok ? "bound" : { kind: "refused", error: answer.error }),
      // Nothing was sent (the passphrase was cancelled, the state moved on): nothing is claimed.
      (error: unknown) => settle(error instanceof NotSent ? unsentOf(step, error) : { kind: "failed", sent: input }),
    );
  };
  return { own, offered, candidate, choice, admitted, step, holder, ready: input !== null && !sending, change, confirm };
}

type Binding = ReturnType<typeof useBinding>;

/** Codes the card words itself; every other refusal is told by the catalogue key of the answer. */
const REASONS: Readonly<Record<string, ProjectsKey>> = {
  "error.repo_mismatch": "projects.reason.repo_mismatch",
  "error.base_commit_unavailable": "projects.reason.base_commit_unavailable",
};

export function refusalReason(t: ProjectsTranslator, { i18n_key, params }: Refusal): string {
  const git = repoRefusalText(params["reason"], params);
  if (git !== undefined) return git;
  const own = REASONS[i18n_key];
  if (own !== undefined) return t(own);
  const values = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, typeof value === "number" ? value : String(value)]));
  return (t as Translator)(i18n_key, values);
}

function outcomeText(t: ProjectsTranslator, step: Step, holder: ProjectRow | undefined): string | null {
  if (holder !== undefined) return t("projects.bound", { project: holder.name });
  if (step.kind === "failed") return t("projects.failed");
  return step.kind === "refused" ? t("projects.refused", { reason: refusalReason(t, step.error) }) : null;
}

/** What came of the last attempt; it takes the focus so that it is read out and Esc still works. */
function Outcome({ t, step, holder }: { readonly t: ProjectsTranslator; readonly step: Step; readonly holder: ProjectRow | undefined }) {
  const message = useRef<HTMLParagraphElement>(null);
  const text = outcomeText(t, step, holder);
  useEffect(() => {
    if (text !== null) message.current?.focus();
  }, [text, step]);
  if (text === null) return null;
  return <p ref={message} tabIndex={-1} role="alert" data-part="refusal">{text}</p>;
}

/** The BB project: chosen from the port's list only, or the reason why there is nothing to choose. */
function bbProjectField(t: ProjectsTranslator, { offered, candidate, change }: Binding, failed: boolean): ReactNode {
  if (failed) return <p role="alert" data-part="refusal">{t("projects.candidates.failed")}</p>;
  if (offered === undefined) return <p role="status" data-part="note">{t("common.loading")}</p>;
  if (candidate === undefined) return <p role="status" data-part="note">{t("projects.candidates.empty")}</p>;
  // The chosen one stays in the list also when the port no longer offers it.
  const listed = offered.some((c) => c.bbProjectId === candidate.bbProjectId) ? offered : [candidate, ...offered];
  return (
    <label>
      {t("projects.dialog.bbProject")}
      <select name="bbProject" value={candidate.bbProjectId} onChange={(e) => change({ candidate: listed.find((c) => c.bbProjectId === e.target.value)! })}>
        {listed.map((c) => <option key={c.bbProjectId} value={c.bbProjectId}>{c.name}</option>)}
      </select>
    </label>
  );
}

function targetFields(t: ProjectsTranslator, { candidate, choice, change }: Binding, { projects, nodes }: BindingDialogProps): ReactNode {
  const nodeName = (nodeId: string) => {
    const node = nodes.find((n) => n.nodeId === nodeId);
    return node === undefined ? nodeId : serverName(t, node);
  };
  const labels = projectLabels(projects, nodeName);
  return (
    <>
      <label>
        {t("projects.dialog.target")}
        <select name="target" value={choice.target} disabled={candidate?.previous !== undefined} onChange={(e) => change({ target: e.target.value })}>
          <option value="">{t("projects.dialog.newTarget")}</option>
          {choice.target !== "" && !projects.some((p) => p.projectId === choice.target)
            ? <option value={choice.target} disabled>{t("projects.dialog.missingTarget")}</option> : null}
          {projects.map((p, i) => <option key={p.projectId} value={p.projectId}>{labels[i]}</option>)}
        </select>
      </label>
      {choice.target === "" ? (
        <label>
          {t("projects.dialog.newName")}
          <input name="newName" value={choice.newName} maxLength={200} onChange={(e) => change({ newName: e.target.value })} />
        </label>
      ) : null}
      {choice.target === "" && choice.newName.trim() === "" ? <p data-part="note">{t("projects.dialog.nameNeeded")}</p> : null}
    </>
  );
}

/** The own node and what can be chosen on it; without it in the snapshot there is nothing to choose. */
function choiceFields(t: ProjectsTranslator, binding: Binding, failed: boolean, props: BindingDialogProps): ReactNode {
  const { own, admitted } = binding;
  if (own === undefined) return <p role="status" data-part="note">{t("projects.nodeMissing")}</p>;
  return (
    <>
      <p>{t("projects.dialog.node", { node: serverName(t, own) })}</p>
      {admitted ? null : <p role="status">{t("projects.nodeRefused", { state: admissionLabel(t, own)! })}</p>}
      {bbProjectField(t, binding, failed)}
      {props.rebind === undefined ? targetFields(t, binding, props) : null}
    </>
  );
}

const CONTROLS = "select:not(:disabled), input:not(:disabled), button:not(:disabled)";

/** Tab goes round the dialog's controls; the order wraps at both ends. */
function cycle(dialog: HTMLElement, back: boolean): void {
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(CONTROLS));
  const at = controls.indexOf(document.activeElement as HTMLElement);
  const next = at === -1 ? (back ? controls.length - 1 : 0) : (at + (back ? -1 : 1) + controls.length) % controls.length;
  controls[next]?.focus();
}

/** Focus stays inside: on the dialog while the list loads, then on the first field, or on «cancel» without one. */
function useDialogFocus(loaded: boolean) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);
  useEffect(() => {
    if (!loaded || document.activeElement !== dialog.current) return;
    dialog.current?.querySelector<HTMLElement>("select:not(:disabled), [data-part='cancel']")?.focus();
  }, [loaded]);
  return dialog;
}

export function BindingDialog(props: BindingDialogProps) {
  const { port, rebind, onClose, t = projectsT } = props;
  const candidates = useCandidates(port);
  const binding = useBinding(props, candidates);
  const dialog = useDialogFocus(candidates.list !== undefined || candidates.failed === true);
  const title = t(rebind === undefined ? "projects.dialog.title" : "projects.dialog.rebind");
  const onKeyDown = (event: KeyboardEvent) => {
    if (leaveField(event)) return;
    if (event.key === "Tab") cycle(dialog.current!, event.shiftKey);
    else if (event.key === "Escape") onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={dialog} tabIndex={-1} data-part="dialog" role="dialog" aria-label={title} onKeyDown={onKeyDown}>
      <h3>{title}</h3>
      {choiceFields(t, binding, candidates.failed === true, props)}
      <Outcome t={t} step={binding.step} holder={binding.holder} />
      <div data-part="actions">
        {/* aria-disabled, not disabled: a disabled button would drop the focus and Esc with it. */}
        <button type="button" aria-disabled={!binding.ready} onClick={binding.confirm}>{t("projects.dialog.confirm")}</button>
        <button type="button" data-part="cancel" onClick={onClose}>{t("projects.dialog.cancel")}</button>
      </div>
    </div>
  );
}
