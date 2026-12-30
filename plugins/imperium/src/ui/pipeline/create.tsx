import { CurrentPlace } from "./place.ts";
import { useContext, useLayoutEffect, useEffect, useMemo, useState } from "react";
import { Decision } from "../kit/decision.tsx";
import { errors, words as w, groupWords } from "../i18n/ru/pipeline.ts";
import { boardT } from "../board/card.tsx";
import { QuickProject, rankedProjects } from "../board/quick-project.tsx";
import { projectChoices } from "./project-choices.ts";
import type { ProjectRow, ProjectsPort } from "../ports.ts";
import { BuiltinNotices } from "./builtin.tsx";
import { ordinaryPipelines, selectedPipeline } from "./ordinary-pipelines.ts";
import type { BuiltinGap, PipelineCatalog, PipelineRow, Draft } from "./port.ts";

export function Create({
  loading,
  offline,
  retryCatalog,
  builtin,
  builtinGaps,
  pipes,
  projects,
  project,
  projectIds,
  busy,
  error,
  send,
  close,
}: {
  loading: boolean;
  offline: boolean;
  retryCatalog?: (() => void) | undefined;
  builtin?: BuiltinGap | null;
  builtinGaps?: PipelineCatalog["builtinGaps"];
  pipes: PipelineRow[];
  projects?: ProjectsPort;
  project: string | null;
  projectIds?: readonly string[];
  busy: boolean;
  error?: string;
  send: (d: Draft) => void;
  close: () => void;
}) {
  const inGroup = projectIds !== undefined;
  const [bound, set] = useState<ProjectRow[]>();
  const [failed, fail] = useState(false);
  const place = useContext(CurrentPlace);
  const [restored] = useState(place?.creation);
  const [selected, choose] = useState(restored?.selected ?? project ?? "");
  const [text, edit] = useState(restored?.text ?? "");
  const [choice, pick] = useState(restored?.choice);
  useLayoutEffect(() => {
    if (place) place.creation = { selected, text, choice };
  }, [place, selected, text, choice]);
  const available = ordinaryPipelines(pipes);
  const pipe = selectedPipeline(available, choice);
  useEffect(() => {
    let live = true;
    projects
      ?.list()
      .then(({ projects }) => {
        if (!live) return;
        const list = projects.filter((p) => p.bindings.some((b) => b.state === "active" && (!inGroup || b.refState === "ok")));
        set(list);
        if (!project && !restored && !inGroup) choose(list.find((p) => p.projectId === localStorage.getItem("imperium.run.project"))?.projectId ?? "");
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [projects, project, inGroup]);
  const choices = useMemo(() => {
    if (bound === undefined) return undefined;
    const members = projectChoices(bound.filter(({ projectId }) => projectIds?.includes(projectId) ?? true));
    try { return rankedProjects(members); }
    catch { return members.map((one) => ({ ...one, recent: false })); }
  }, [bound, projectIds]);
  const [discard, ask] = useState(false);
  function cancel() {
    if (busy) return;
    if (text) ask(true);
    else close();
  }
  const disabled = loading || !!retryCatalog || busy || !text.trim() || !pipe || !choices?.some((p) => p.id === selected);
  const submit = (start: boolean) => {
    if (disabled) return;
    send({
      name: "pipeline.run.create",
      scope: { project: selected },
      payload: { pipeline_id: pipe, title: [...text.trim().split("\n")[0]].slice(0, 200).join(""), text: text.trim(), start },
    });
  };
  return (
    <>
      <Decision title={w.create} onClose={cancel}>
        {failed ? (
          w.failed
        ) : !projects || choices?.length === 0 ? (
          projectIds === undefined ? w.bind : groupWords.noProjects
        ) : !choices ? (
          w.loading
        ) : (
          <QuickProject t={boardT} projects={choices} value={selected} locked={false} choose={choose} />
        )}
        <label>
          {w.pipeline}
          <select disabled={busy} value={pipe} onChange={(e) => pick(e.target.value)}>
            {!pipe && <option value="" disabled>{w.selectPipeline}</option>}
            {available.map((p) => (
              <option key={p.pipelineId} value={p.pipelineId}>
                {p.name} · {w.version} {p.version}
              </option>
            ))}
          </select>
        </label>
        {loading ? <p role="status">{w.loading}</p> : retryCatalog ? (
          <p role="alert">{offline ? w.offline : w.offline + ". " + w.catalogFailed} <button type="button" onClick={retryCatalog}>{w.retry}</button></p>
        ) : builtin || builtinGaps?.length ? <BuiltinNotices builtin={builtin} gaps={builtinGaps} /> : !available.length && w.noPipeline}
        <label>
          {w.what}
          <textarea rows={6} disabled={busy} value={text} onChange={(e) => edit(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div data-part="actions">
          <button disabled={busy} onClick={cancel}>
            {w.cancel}
          </button>
          <button disabled={disabled} onClick={() => submit(false)}>
            {w.new}
          </button>
          <button disabled={disabled} onClick={() => submit(true)}>
            {w.now}
          </button>
        </div>
      </Decision>
      {discard && (
        <Decision title={errors.discardQuestion} onClose={() => ask(false)}>
          <div data-part="actions">
            <button onClick={() => ask(false)}>{w.resume}</button>
            <button onClick={close}>{errors.confirm}</button>
          </div>
        </Decision>
      )}
    </>
  );
}

function IdeasPath({ path, available }: { path?: string | null | undefined; available: boolean }) {
  if (path === undefined) return <p role="status">{w.loading}</p>;
  if (path === null) return <p role="alert">Каталог «Идеи» недоступен. Проверьте его путь в настройках Империума.</p>;
  return <>
    <p style={{ overflowWrap: "anywhere" }}>Каталог «Идеи» — {path}. Путь можно изменить в настройках Империума.</p>
    {!available && <p role="status">Конвейер для нового проекта недоступен.</p>}
  </>;
}

export function CreateNewProject({ path, pipes, busy, error, close, send }: {
  path?: string | null | undefined;
  pipes: readonly PipelineRow[];
  busy: boolean;
  error?: string;
  close: () => void;
  send: (draft: Draft) => void;
}) {
  const place = useContext(CurrentPlace);
  const [draft, edit] = useState(place?.newProject ?? { title: "", text: "", pipeline: "" });
  const [discard, ask] = useState(false);
  useLayoutEffect(() => {
    if (place) place.newProject = draft;
  }, [place, draft]);
  const pipeline = pipes.find((p) => p.pipelineId === draft.pipeline)?.pipelineId ?? pipes[0]?.pipelineId;
  const title = draft.title.trim();
  const text = draft.text.trim();
  const ready = [!busy, path, pipeline, title, text, [...title].length <= 200, [...text].length <= 16_000].every(Boolean);
  function cancel() {
    if (busy) return;
    if (draft.title || draft.text) ask(true);
    else close();
  }
  const submit = (start: boolean) => {
    if (ready && pipeline !== undefined) send({ name: "pipeline.run.create", scope: {}, payload: { pipeline_id: pipeline, title, text, start } });
  };
  return <>
    <Decision title="Новый проект" onClose={cancel}>
      <label>Название<input disabled={busy} value={draft.title} onChange={(e) => edit({ ...draft, title: e.target.value })} /></label>
      <label>Идея<textarea rows={6} disabled={busy} value={draft.text} onChange={(e) => edit({ ...draft, text: e.target.value })} /></label>
      {pipes.length > 1 && <label>{w.pipeline}
        <select disabled={busy} value={pipeline} onChange={(e) => edit({ ...draft, pipeline: e.target.value })}>
          {pipes.map((p) => <option key={p.pipelineId} value={p.pipelineId}>{p.name}</option>)}
        </select>
      </label>}
      <IdeasPath path={path} available={pipeline !== undefined} />
      {error && <p role="alert">{error}</p>}
      <div data-part="actions">
        <button disabled={busy} onClick={cancel}>{w.cancel}</button>
        <button disabled={!ready} onClick={() => submit(false)}>Бэклог</button>
        <button disabled={!ready} onClick={() => submit(true)}>Отдать в работу</button>
      </div>
    </Decision>
    {discard && <Decision title={errors.discardQuestion} onClose={() => ask(false)}>
      <div data-part="actions">
        <button onClick={() => ask(false)}>{w.resume}</button>
        <button onClick={close}>{errors.confirm}</button>
      </div>
    </Decision>}
  </>;
}
