// The launch settings of the header (P4-14; D636, D820): what is in force and a form with a confirmation. What the
// form sends as `expected` is what was shown at the first change.
import { useState, type FormEvent, type ReactNode } from "react";
import { Decision } from "../kit/decision.tsx";
import { useRead } from "../state/use-read.ts";
import type { LaunchInput, LaunchValues, ProjectsPort, TeamView } from "../ports.ts";
import { executorProviderName } from "../kit/executor-model.tsx";
import { MODES, ATTESTABLE_PROVIDERS } from "./launch-values.ts";
import type { S1Translator } from "./text.ts";

type Mode = (typeof MODES)[number];

const NAMES = { "accept-edits": "s1.mode.name.acceptEdits", auto: "s1.mode.name.auto", full: "s1.mode.name.full" } as const;
const SHOWN = { "accept-edits": "s1.mode.acceptEdits", auto: "s1.mode.auto", full: "s1.mode.full" } as const;
const known = (mode: string): mode is Mode => (MODES as readonly string[]).includes(mode);

export function LaunchSummary({ t, team }: { readonly t: S1Translator; readonly team: TeamView }) {
  const { permissionMode, allowedProjects, attestedProviders } = team.launch;
  const invalid = (setting: string) => team.invalid.includes(setting);
  const providers = ATTESTABLE_PROVIDERS.filter((id) => attestedProviders.includes(id)).map(executorProviderName);
  const projects = allowedProjects.length === 0 ? t("s1.projects.none") : t("s1.projects.count", { count: allowedProjects.length });
  return (
    <>
      <span>{t(known(permissionMode) ? SHOWN[permissionMode] : "s1.mode.invalid")}</span>
      <span>{invalid("allowedProjects") ? t("s1.projects.invalid") : projects}</span>
      <span>{invalid("attestedProviders") ? t("s1.provider.invalid") : providers.length ? t("s1.provider.yes", { providers: providers.join(", ") }) : t("s1.provider.no")}</span>
    </>
  );
}

interface Bound {
  readonly id: string;
  readonly label: string;
}

function useBound(projects: Pick<ProjectsPort, "list"> | undefined, revision: string) {
  return useRead(async () => {
    if (!projects) return null;
    const snapshot = await projects.list();
    const list = snapshot.projects.flatMap((project) =>
      project.bindings.filter((binding) => binding.state === "active").map((binding) => ({ id: binding.bbProjectId, label: project.name })));
    const unique = [...new Map(list.map((one) => [one.id, one])).values()];
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const { label } of unique) {
      if (names.has(label)) repeated.add(label);
      names.add(label);
    }
    return unique.map(({ id, label }) => ({ id, label: repeated.has(label) ? label + " · " + id : label }));
  }, revision);
}

interface Draft {
  /** null: the stored mode is not valid and none is chosen yet. */
  readonly mode: Mode | null;
  readonly projects: readonly string[];
  readonly attested: readonly string[];
}

const draftOf = ({ permissionMode, allowedProjects, attestedProviders }: LaunchValues): Draft =>
  ({ mode: known(permissionMode) ? permissionMode : null, projects: allowedProjects, attested: attestedProviders });

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** The command of the draft; null: no mode is chosen or nothing differs from what was shown. */
function inputOf(base: LaunchValues, { mode, projects, attested }: Draft): LaunchInput | null {
  if (mode === null) return null;
  const attestedProviders = [...attested].sort();
  if (mode === base.permissionMode && sameList(projects, base.allowedProjects) && sameList(attestedProviders, base.attestedProviders)) return null;
  return { permissionMode: mode, allowedProjects: [...projects].sort(), attestedProviders, expected: base };
}

function ProjectBoxes({ t, bind, retry, bound, base, chosen, onChange }: {
  readonly t: S1Translator;
  readonly bound: readonly Bound[] | null | undefined;
  readonly base: LaunchValues;
  readonly bind: ReactNode;
  readonly retry: () => void;
  readonly chosen: readonly string[];
  readonly onChange: (projects: readonly string[]) => void;
}) {
  if (bound === undefined) return <p role="status">{t("common.loading")}</p>;
  const listed = new Set(bound?.map((one) => one.id));
  // Allowed before and not in the list: it must stay visible, or it could not be taken off.
  const rest = base.allowedProjects.filter((id) => !listed.has(id))
    .map((id) => ({ id, label: bound === null ? id : t("s1.projects.unbound", { id }) }));
  const rows = [...(bound ?? []), ...rest];
  return (
    <fieldset>
      <legend>{t("s1.launch.projects")}</legend>
      {bound === null ? <p role="alert">{t("s1.projects.failed")} <button type="button" onClick={retry}>{t("common.retry")}</button></p> : null}
      {bound && rows.length === 0 ? <div data-part="no-project"><p>{t("s1.launch.noProjects")}</p>{bind}</div> : null}
      {rows.map(({ id, label }) => (
        <label key={id}>
          <input type="checkbox" checked={chosen.includes(id)} onChange={(event) => onChange(event.target.checked ? [...chosen, id] : chosen.filter((one) => one !== id))} />
          <svg width="17" height="17" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor"><path d="M2 5q0-2 2-2h4l2 2h6q2 0 2 2v8q0 2-2 2H4q-2 0-2-2zM2 8h16" /></svg>
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/** The projects by name, so a change of one for another is seen; an id without a binding stands for itself. */
function ProjectChanges({ t, input, bound }: { readonly t: S1Translator; readonly input: LaunchInput; readonly bound: readonly Bound[] | null | undefined }) {
  const before = input.expected.allowedProjects;
  const after = input.allowedProjects;
  const named = (ids: readonly string[]) => ids.map((id) => bound?.find((one) => one.id === id)?.label ?? id).join(", ");
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  return (
    <>
      <p>{t("s1.launch.changeProjects", { from: named(before) || t("s1.launch.noneNamed"), to: named(after) || t("s1.launch.noneNamed") })}</p>
      {added.length === 0 ? null : <p>{t("s1.launch.added", { names: named(added) })}</p>}
      {removed.length === 0 ? null : <p>{t("s1.launch.removed", { names: named(removed) })}</p>}
    </>
  );
}

function Changes({ t, input, bound }: { readonly t: S1Translator; readonly input: LaunchInput; readonly bound: readonly Bound[] | null | undefined }) {
  const { expected } = input;
  const changed = ATTESTABLE_PROVIDERS.filter((id) => expected.attestedProviders.includes(id) !== input.attestedProviders.includes(id));
  const from = known(expected.permissionMode) ? t(NAMES[expected.permissionMode]) : t("s1.invalidValue");
  return (
    <>
      {expected.permissionMode !== input.permissionMode && <p>{t("s1.launch.changeMode", { from, to: t(NAMES[input.permissionMode as Mode]) })}</p>}
      {input.permissionMode === "full" && <p role="note">{t("s1.launch.fullWarning")}</p>}
      {!sameList(expected.allowedProjects, input.allowedProjects) && <ProjectChanges t={t} input={input} bound={bound} />}
      {changed.map((id) => <p key={id}>{t(input.attestedProviders.includes(id) ? "s1.launch.attestOn" : "s1.launch.attestOff", { provider: executorProviderName(id) })}</p>)}
    </>
  );
}

export function LaunchSettings({ t, team, projects, onSend, busy, bind, revision }: {
  readonly t: S1Translator;
  readonly team: TeamView;
  readonly busy: boolean;
  readonly bind: ReactNode;
  readonly revision: string;
  readonly projects: Pick<ProjectsPort, "list"> | undefined;
  readonly onSend: (input: LaunchInput) => void;
}) {
  const [change, edit] = useState<{ base: LaunchValues; draft: Draft } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const read = useBound(projects, revision);
  const bound = read.failed ? null : read.data;
  const base = change?.base ?? team.launch;
  const draft = change?.draft ?? draftOf(base);
  const input = inputOf(base, draft);
  const ready = input !== null && bound !== undefined && !busy;
  const set = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    edit(inputOf(base, next) === null && next.mode !== null ? null : { base, draft: next });
  };
  const reset = () => { edit(null); setConfirming(false); };
  const next = (event: FormEvent) => {
    event.preventDefault();
    if (ready) setConfirming(true);
  };
  return (
    <>
      {confirming && input && <Decision title={t("s1.launch.title")} onClose={() => setConfirming(false)}>
        <Changes t={t} input={input} bound={bound} />
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
          <button type="button" disabled={!ready} onClick={() => { onSend(input); reset(); }}>{t("s1.confirm")}</button>
        </div>
      </Decision>}
      <form data-part="launch-form" onSubmit={next}>
        <fieldset>
          <legend>{t("s1.launch.mode")}</legend>
          {MODES.map((mode) => (
            <label key={mode}>
              <input type="radio" name="mode" checked={draft.mode === mode} onChange={() => set({ mode })} />
              {t(NAMES[mode])}
            </label>
          ))}
        </fieldset>
        {draft.mode === "full" && <p role="note">{t("s1.launch.fullWarning")}</p>}
        <ProjectBoxes bind={bind} retry={read.load} t={t} bound={bound} base={base} chosen={draft.projects} onChange={(chosen) => set({ projects: chosen })} />
        {ATTESTABLE_PROVIDERS.map((id) => (
          <label key={id} data-part="attest">
            <input type="checkbox" checked={draft.attested.includes(id)}
              onChange={(event) => set({ attested: event.target.checked ? [...draft.attested, id] : draft.attested.filter((provider) => provider !== id) })} />
            {t("s1.launch.attest", { provider: executorProviderName(id) })}
          </label>
        ))}
        <p data-part="muted">{t("s1.launch.attestNote")}</p>
        <div data-part="actions">
          {input && <button type="button" onClick={reset}>{t("common.cancel")}</button>}
          <button type="submit" aria-disabled={!ready}>{t("s1.launch.next")}</button>
        </div>
      </form>
    </>
  );
}
