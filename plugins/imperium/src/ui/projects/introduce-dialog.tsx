import { leaveField } from "../shell/escape.tsx";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { wishLimit, wishLines, type IntroductionFlags, type IntroductionPreview } from "../../core/domain/introduction.ts";
import type { BbProjectCandidate, IntroduceInput, ProjectsPort, ProjectsSnapshot } from "../ports.ts";
import { NotSent } from "../not-sent.ts";
import { bindInputOf, projectLabels, refusalReason } from "./binding-dialog.tsx";
import { acceptsAssignments, admissionLabel, projectsT, serverName, type ProjectsTranslator } from "./server-badge.tsx";

export interface IntroduceExisting {
  readonly projectId: string;
  readonly bindingId: string;
  readonly bbProjectId: string;
  readonly flags: IntroductionFlags;
}

interface Props {
  readonly port: ProjectsPort;
  readonly existing?: IntroduceExisting;
  readonly opener?: RefObject<HTMLElement | null>;
  readonly onAnswer: () => void;
  readonly onClose: () => void;
  readonly t?: ProjectsTranslator;
}

/** Ревизия не входит в выбор: её можно освежить, не спрашивая владельца. */
interface Destination {
  readonly key: string;
  readonly label: string;
  readonly id: string;
}

type Choices = { readonly data: ProjectsSnapshot; readonly candidates: readonly BbProjectCandidate[] };

function useChoices(port: ProjectsPort, existing: boolean) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; choices?: Choices; failed?: boolean }>();
  useEffect(() => {
    if (existing) return;
    let active = true;
    Promise.all([port.list(), port.candidates()]).then(([data, candidates]) => {
      if (active) setResult({ revision, choices: { data, candidates } });
    }, () => { if (active) setResult((previous) => ({ ...previous, revision, failed: true })); });
    return () => { active = false; };
  }, [port, existing, revision]);
  return { choices: result?.choices, failed: result?.failed, loading: !existing && result?.revision !== revision, reload: () => setRevision((n) => n + 1) };
}

function usePreview(port: ProjectsPort, bbProjectId: string | undefined, { map, review }: IntroductionFlags) {
  const [preview, setPreview] = useState<{ key: string; value: IntroductionPreview }>();
  const key = JSON.stringify([bbProjectId, map, review]);
  useEffect(() => {
    if (bbProjectId === undefined || port.inventory === undefined) return;
    let active = true;
    port.inventory(bbProjectId, { map, review }).then(
      (value) => { if (active) setPreview({ key, value }); },
      () => { if (active) setPreview({ key, value: { ok: false, code: "git_unavailable" } }); },
    );
    return () => { active = false; };
  }, [port, bbProjectId, map, review, key]);
  return preview?.key === key ? preview.value : undefined;
}

const spaced = (value: number): string => value.toLocaleString("ru-RU");

const controls = "select, input, textarea, summary, button";

function useDialogFocus(opener: Props["opener"]) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    const trigger = opener?.current ?? document.activeElement;
    if (typeof node.showModal === "function") node.showModal();
    else node.open = true;
    node.focus();
    return () => {
      node.close?.();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [opener]);
  return dialog;
}

function cycle(event: KeyboardEvent<HTMLDialogElement>) {
  const dialog = event.currentTarget;
  const tabbable = Array.from(dialog.querySelectorAll<HTMLElement>(controls)).filter((element) => {
    const collapsed = element.closest("details:not([open])");
    return !element.matches(":disabled") && (collapsed === null || element.tagName === "SUMMARY");
  });
  const active = tabbable.indexOf(document.activeElement as HTMLElement);
  const next = active < 0 ? (event.shiftKey ? -1 : 0) : (active + (event.shiftKey ? -1 : 1) + tabbable.length) % tabbable.length;
  tabbable.at(next)?.focus();
}

const style = `
dialog.imperium-introduce { box-sizing: border-box; margin: auto; inline-size: min(36rem, calc(100vw - 32px)); max-block-size: calc(100dvh - 32px); overflow: auto; padding: 22px; border: 0; border-radius: 16px; background: var(--background); color: var(--foreground); font: 14px/1.5 system-ui; }
dialog.imperium-introduce::backdrop { background: rgb(0 0 0 / .38); backdrop-filter: blur(5px); }
dialog.imperium-introduce > form { display: grid; gap: 14px; min-inline-size: 0; }
dialog.imperium-introduce label, dialog.imperium-introduce fieldset { display: grid; gap: 6px; min-inline-size: 0; }
dialog.imperium-introduce fieldset, dialog.imperium-introduce p, dialog.imperium-introduce h2 { margin: 0; overflow-wrap: anywhere; }
dialog.imperium-introduce fieldset { padding: 0; border: 0; gap: 10px; }
dialog.imperium-introduce h2 { font-size: 18px; }
dialog.imperium-introduce label.introduction-check { display: flex; align-items: flex-start; gap: 8px; }
dialog.imperium-introduce label.introduction-check input { flex: none; inline-size: 16px; block-size: 16px; min-block-size: 0; margin: 3px 0 0; padding: 0; }
dialog.imperium-introduce input:not([type=checkbox]), dialog.imperium-introduce select, dialog.imperium-introduce textarea { box-sizing: border-box; inline-size: 100%; }
dialog.imperium-introduce textarea { resize: vertical; }
dialog.imperium-introduce [data-part=facts] { display: grid; gap: 4px; color: var(--muted-foreground); font-size: 13px; }
dialog.imperium-introduce details[open] > summary { margin-block-end: 10px; }
dialog.imperium-introduce details > label + label { margin-block-start: 10px; }
dialog.imperium-introduce [data-part=actions] { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
dialog.imperium-introduce [data-part=actions] button { min-block-size: 37px; border-radius: 8px; }
dialog.imperium-introduce [data-part=actions] button[type=submit] { background: var(--primary); color: var(--primary-foreground); font-weight: 600; }
`;

export function IntroduceDialog({ port, existing, opener, onAnswer, onClose, t = projectsT }: Props) {
  const { choices, failed, loading, reload } = useChoices(port, existing !== undefined);
  const [picked, pick] = useState<BbProjectCandidate>();
  const [approved, setApproved] = useState<Destination>();
  const [target, setTarget] = useState("");
  const [name, setName] = useState<string>();
  const [wishes, setWishes] = useState("");
  const [flags, setFlags] = useState<IntroductionFlags>(existing?.flags ?? { map: true, review: true });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [serverWishError, setServerWishError] = useState<string>();
  const wishField = useRef<HTMLTextAreaElement>(null);
  const wishErrorId = useId();
  const busy = useRef(false);
  const dialog = useDialogFocus(opener);
  const outcome = useRef<HTMLParagraphElement>(null);
  const targetNotice = useRef<HTMLParagraphElement>(null);
  const advanced = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (failure !== undefined) outcome.current?.focus(); }, [failure]);

  const own = choices?.data.nodes.find(({ local }) => local);
  const candidates = (choices?.candidates.filter(({ nodeId }) => nodeId === own?.nodeId) ?? [])
    .sort((a, b) => a.name.localeCompare(b.name, "ru", { sensitivity: "base", numeric: true }));
  const offered = picked === undefined ? candidates[0] : candidates.find(({ bbProjectId }) => bbProjectId === picked.bbProjectId);
  const candidate = offered ?? picked;
  const listed = candidate !== undefined && offered === undefined ? [candidate, ...candidates] : candidates;
  const preview = usePreview(port, flags.map || flags.review ? existing?.bbProjectId ?? offered?.bbProjectId : undefined, flags);
  const projects = choices?.data.projects ?? [];
  const selectedTarget = candidate?.previous?.projectId ?? target;
  const newName = name ?? candidate?.name ?? "";
  const labels = projectLabels(projects, (nodeId) => {
    const node = choices?.data.nodes.find((entry) => entry.nodeId === nodeId);
    return node === undefined ? nodeId : serverName(t, node);
  });
  const targetLabel = selectedTarget === ""
    ? newName.trim() || undefined
    : labels[projects.findIndex(({ projectId }) => projectId === selectedTarget)];
  const destination: Destination | undefined = offered === undefined || targetLabel === undefined ? undefined : {
    key: JSON.stringify([offered.nodeId, offered.bbProjectId, selectedTarget, selectedTarget === "" ? newName.trim() : ""]),
    label: `${offered.name} → ${targetLabel}`,
    id: `${offered.nodeId}/${offered.bbProjectId}${selectedTarget === "" ? "" : ` → ${selectedTarget}`}`,
  };
  const targetChanged = approved !== undefined && !loading && !failed && destination?.key !== approved.key;
  const duplicateLabel = targetChanged && destination !== undefined && destination.label === approved.label;
  const explain = (choice: Destination) => duplicateLabel ? `${choice.label} (${choice.id})` : choice.label;
  const binding = own !== undefined && acceptsAssignments(own) && !loading && !failed && destination !== undefined
    ? bindInputOf({ target: selectedTarget, newName }, offered, projects) : null;
  useEffect(() => {
    if (approved === undefined && destination !== undefined && !loading && !failed) setApproved(destination);
  }, [approved, destination, loading, failed]);
  useEffect(() => {
    if (targetChanged && advanced.current !== null) {
      advanced.current.open = true;
      targetNotice.current?.focus();
    }
  }, [targetChanged]);
  const current = existing === undefined ? candidate?.bbProjectId : existing.bbProjectId;
  useEffect(() => {
    if (document.activeElement === dialog.current && (current !== undefined || failed || choices !== undefined)) {
      dialog.current?.querySelector<HTMLElement>('select[name="bbProject"], textarea, [data-part="cancel"]')?.focus();
    }
  }, [current, failed, choices, dialog]);

  const lines = wishes === "" ? [] : wishes.split(/\r\n|\n|\r/);
  const limit = wishLimit(wishLines(lines));
  const localWishError = limit === undefined ? undefined : limit.code === "invalid_payload"
    ? t("projects.introduce.wishes.count", { max: limit.params.max })
    : t("projects.introduce.wishes.length", { max: limit.params.max, line: limit.params.line });
  const wishError = localWishError ?? serverWishError;
  const input: IntroduceInput | null = existing !== undefined
    ? { projectId: existing.projectId, bindingId: existing.bindingId, wishes: lines, ...flags }
    : binding === null || targetChanged ? null : { binding, wishes: lines, ...flags };
  const submit = async () => {
    if (input === null || localWishError !== undefined || busy.current || port.introduce === undefined) return;
    if (candidate !== undefined) pick(candidate);
    if (destination !== undefined) setApproved(destination);
    busy.current = true;
    setSending(true);
    setFailure(undefined);
    setServerWishError(undefined);
    try {
      const answer = await port.introduce(input);
      onAnswer();
      if (dialog.current === null) return;
      if (answer.ok) {
        onClose();
      } else {
        const { i18n_key, params } = answer.error;
        if (existing === undefined && i18n_key === "error.rev_conflict") reload();
        if (params.field === "wishes" && typeof params.max === "number") {
          setServerWishError(typeof params.line === "number"
            ? t("projects.introduce.wishes.length", { max: params.max, line: params.line })
            : t("projects.introduce.wishes.count", { max: params.max }));
          wishField.current?.focus();
        } else {
          setFailure(t("projects.introduce.refused", { reason: refusalReason(t, answer.error) }));
        }
      }
    } catch (error) {
      if (dialog.current !== null) {
        if (error instanceof NotSent && error.reason === "changed" && existing === undefined) reload();
        setFailure(t("projects.introduce.failed"));
      }
    } finally {
      busy.current = false;
      if (dialog.current !== null) setSending(false);
    }
  };
  const keyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    if (leaveField(event)) return;
    if (event.key === "Escape") onClose();
    else if (event.key === "Tab") cycle(event);
    else return;
    event.preventDefault();
  };
  const title = t(existing ? "projects.introduce.existing" : "projects.introduce.title");
  const estimate = preview?.ok === true && preview.tokens !== null
    ? t("projects.introduce.estimate", { files: spaced(preview.files), lines: spaced(preview.lines), tokens: spaced(preview.tokens) })
    : t("projects.introduce.unknown");
  return (
    <dialog ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className="imperium-introduce"
      onClick={(event) => event.stopPropagation()} onKeyDown={keyDown} onKeyUp={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
      <style>{style}</style>
      <form onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void submit(); }}>
        <h2>{title}</h2>
        {existing === undefined && (candidate === undefined
          ? <p role="status">{t(failed ? "projects.candidates.failed" : choices ? "projects.candidates.empty" : "common.loading")}</p>
          : <label>{t("projects.dialog.bbProject")}
            <select name="bbProject" value={candidate.bbProjectId} disabled={sending || loading} onChange={(event) => {
              pick(candidates.find(({ bbProjectId }) => bbProjectId === event.target.value));
              setName(undefined);
              setApproved(undefined);
            }}>
              {listed.map((entry) => <option key={entry.bbProjectId} value={entry.bbProjectId} disabled={!candidates.includes(entry)}>{entry.name}</option>)}
            </select>
          </label>)}
        {targetChanged ? <p ref={targetNotice} role="alert" tabIndex={-1}>
          {t("projects.introduce.target.changed", {
            before: explain(approved), after: destination === undefined ? t("projects.dialog.missingTarget") : explain(destination),
          })}
        </p> : destination !== undefined && selectedTarget !== "" && <p>{t("projects.introduce.target.current", { target: destination.label })}</p>}
        {failed && <button type="button" disabled={loading} onClick={reload}>{t("common.retry")}</button>}
        {own !== undefined && !acceptsAssignments(own) && <p role="status">{t("projects.nodeRefused", { state: admissionLabel(t, own)! })}</p>}
        <label>{t("projects.introduce.wishes")}
          <textarea ref={wishField} name="wishes" rows={3} value={wishes} disabled={sending}
            aria-invalid={wishError !== undefined || undefined} aria-describedby={wishError === undefined ? undefined : wishErrorId}
            onChange={(event) => { setWishes(event.target.value); setServerWishError(undefined); }} />
        </label>
        {wishError !== undefined && <p id={wishErrorId} role="alert">{wishError}</p>}
        <fieldset disabled={sending}>
          <label className="introduction-check"><input name="map" type="checkbox" checked={flags.map}
            onChange={(event) => setFlags({ ...flags, map: event.target.checked, ...(flags.scheme ? { scheme: event.target.checked } : {}) })} /> {t("projects.introduce.map")}</label>
          <label className="introduction-check"><input name="review" type="checkbox" checked={flags.review}
            onChange={(event) => setFlags({ ...flags, review: event.target.checked })} /> {t("projects.introduce.review")}</label>
          <label className="introduction-check"><input name="scheme" type="checkbox" checked={flags.map && flags.scheme === true}
            disabled={!flags.map} onChange={(event) => setFlags({ ...flags, scheme: event.target.checked })} /> {t("projects.introduce.scheme")}</label>
        </fieldset>
        <div data-part="facts">
          <p role="status">{estimate}</p>
          {preview?.ok && preview.dirty && <p>{t("projects.introduce.dirty")}</p>}
          {(flags.map || flags.review) && <p>{t("projects.introduce.secret")}</p>}
        </div>
        {existing === undefined && <details ref={advanced}>
          <summary>{t("projects.introduce.advanced")}</summary>
          <label>{t("projects.dialog.target")}
            <select name="target" value={selectedTarget} disabled={sending || loading || candidate?.previous !== undefined}
              onChange={(event) => { setTarget(event.target.value); setApproved(undefined); }}>
              <option value="">{t("projects.dialog.newTarget")}</option>
              {selectedTarget !== "" && !projects.some(({ projectId }) => projectId === selectedTarget)
                && <option value={selectedTarget} disabled>{t("projects.dialog.missingTarget")}</option>}
              {projects.map(({ projectId }, at) => <option key={projectId} value={projectId}>{labels[at]}</option>)}
            </select>
          </label>
          {selectedTarget === "" && <label>{t("projects.dialog.newName")}
            <input name="newName" maxLength={200} value={newName} disabled={sending} onChange={(event) => { setName(event.target.value); setApproved(undefined); }} />
          </label>}
          {targetChanged && destination !== undefined && <button type="button" disabled={binding === null || sending}
            onClick={() => { pick(offered); setTarget(selectedTarget); setApproved(destination); }}>{t("projects.introduce.target.choose")}</button>}
        </details>}
        {failure !== undefined && !targetChanged && <p ref={outcome} role="alert" tabIndex={-1}>{failure}</p>}
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("projects.dialog.cancel")}</button>
          <button type="submit" disabled={input === null || sending || localWishError !== undefined}>{t(existing ? "projects.introduce.start" : "projects.introduce.confirm")}</button>
        </div>
      </form>
    </dialog>
  );
}
