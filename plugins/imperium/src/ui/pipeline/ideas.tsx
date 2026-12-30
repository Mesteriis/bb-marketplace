import { useEffect, useState } from "react";
import { Decision } from "../kit/decision.tsx";
import { errors, focusWords as t, words as w } from "../i18n/ru/pipeline.ts";
import { projectChoices } from "./project-choices.ts";
import type { ProjectRow, ProjectsPort } from "../ports.ts";
import type { Draft, Idea, PipelineRow } from "./port.ts";
import { usePlace } from "./place.ts";
import { ordinaryPipelines, selectedPipeline } from "./ordinary-pipelines.ts";

export type Actions = {
  busy: boolean;
  error?: string;
  send: (draft: Draft) => Promise<unknown>;
};
function ideaCommand(idea: Idea, verb: "update" | "delete", payload = {}): Draft {
  return { name: "pipeline.run." + verb, expectedRev: idea.rev, scope: {campaign: idea.runId}, payload };
}

export function AddIdea({project, projects, projectIds, pipes, busy, send}: Actions & {
  project: string | null; projects?: ProjectsPort; projectIds?: readonly string[]; pipes: PipelineRow[];
}) {
  const [draft, edit] = usePlace("idea", undefined);
  const [choices, set] = useState<ProjectRow[]>();
  const [failed, fail] = useState(false);
  const inGroup = projectIds !== undefined;
  const adding = draft !== undefined;
  useEffect(() => {
    if (!adding || project || !projects) return;
    let live = true;
    fail(false);
    projects.list().then(({projects}) => {
      if (live) set(projects.filter(p => p.bindings.some(b => b.state === "active" && (!inGroup || b.refState === "ok"))));
    }).catch(() => { if (live) fail(true); });
    return () => { live = false; };
  }, [adding, project, projects, inGroup]);
  const members = choices && projectChoices(choices.filter(({ projectId }) => projectIds?.includes(projectId) ?? true));
  const available = ordinaryPipelines(pipes);
  const pipe = selectedPipeline(available, draft?.pipe);
  if (!draft) return <button className="ip-add" onClick={() => edit({text:"", project:project ?? "", pipe:""})}>{w.idea}</button>;
  const text = draft.text.trim();
  const ready = !busy && text && (project || members?.some(c=>c.projectId === draft.project)) && pipe;
  return <form className="ip-idea" onSubmit={async e => {
    e.preventDefault();
    if (ready && await send({name:"pipeline.run.create",scope:{project:draft.project},
      payload:{start:false,title:[...text].slice(0,200).join(""),text,pipeline_id:pipe}})) edit(undefined);
  }}>
    <input autoFocus aria-label={w.what} placeholder={w.what} disabled={busy} value={draft.text}
      onChange={e => edit({...draft,text:e.target.value})} />
    {!project && (failed ? <span>{w.failed}</span> : members?.length === 0 ? <span>{w.bind}</span> :
      <select aria-label={w.project} disabled={busy} value={draft.project} onChange={e=>edit({...draft,project:e.target.value})}>
        <option value="">{w.selectProject}</option>
        {members?.map(c=><option key={c.projectId} value={c.projectId}>{c.label}</option>)}
      </select>)}
    {!available.length ? <span>{w.noPipeline}</span> :
      (available.length > 1 || !pipe) && <select aria-label={w.pipeline} disabled={busy} value={pipe} onChange={e=>edit({...draft,pipe:e.target.value})}>
        {!pipe && <option value="" disabled>{w.selectPipeline}</option>}
        {available.map(p=><option key={p.pipelineId} value={p.pipelineId}>{p.name}</option>)}
      </select>}
    <button disabled={!ready}>{w.new}</button>
    <button type="button" disabled={busy} onClick={()=>edit(undefined)}>{w.cancel}</button>
  </form>;
}

export function EditIdea({idea, latest, close, send, busy, error}: Actions & {idea: Idea; latest?: Idea; close:()=>void}) {
  const [text, edit] = useState(idea.text);
  const [deleting, remove] = useState(false);
  const changed=latest?.rev!==idea.rev;
  const value = text.trim();
  async function submit() {
    if (!latest || (changed && deleting)) return;
    const draft = deleting ? ideaCommand(idea,"delete") : ideaCommand(latest,"update",{
      title:[...value.split("\n")[0]].slice(0,200).join(""),text:value,
    });
    if (await send(draft)) close();
  }
  return <Decision title={deleting ? w.deleteIdea : w.editIdea} onClose={()=>{ if (!busy) deleting ? remove(false) : close(); }}>
    <p>{idea.projectName} · {idea.pipelineName}</p>
    {deleting ? <b>{idea.title}</b> : <textarea aria-label={w.what} rows={6} disabled={busy} value={text} onChange={e=>edit(e.target.value)}/>}
    {changed && <section role="status">
      <b>{latest ? t.changedIdea : t.missingIdea}</b>
      {latest && <p style={{whiteSpace:"pre-wrap"}}>{latest.pipelineName} · {latest.text}</p>}
    </section>}
    {error && !(changed && error===errors.rev_conflict) && <p role="alert">{error}</p>}
    <div data-part="actions">
      {!deleting && !changed && <button disabled={busy} onClick={()=>remove(true)}>{w.delete}</button>}
      <button disabled={busy} onClick={()=>deleting ? remove(false) : close()}>{w.cancel}</button>
      <button disabled={busy || !latest || (deleting ? changed : !value)} onClick={submit}>{deleting ? w.delete : changed ? t.saveMine : w.save}</button>
    </div>
  </Decision>;
}


export function useReviewIdeas(ideas: Idea[], busy: boolean, send: Actions["send"], error?: string) {
  const [reviewOnly, showReview] = useState(false);
  const review = ideas.filter(idea => idea.source === "review");
  const [selection, select] = useState<ReadonlyMap<string, number>>(new Map());
  const [confirming, confirm] = useState<readonly { campaign: string; rev: number; title: string }[]>();
  const [failed, fail] = useState(false);
  const [removing, remove] = useState(false);
  const chosen = review.filter(idea => selection.get(idea.runId) === idea.rev);
  const locked = busy || removing;
  function toggle(idea: Idea) {
    select(previous => {
      const next = new Map(previous);
      if (next.get(idea.runId) === idea.rev) next.delete(idea.runId);
      else next.set(idea.runId, idea.rev);
      return next;
    });
  }
  async function submit() {
    if (confirming === undefined) return;
    remove(true);
    fail(false);
    try {
      if (await send({ name: "pipeline.run.delete.selected", scope: {}, payload: { items: confirming.map(({ campaign, rev }) => ({ campaign, rev })) } })) select(new Map());
      else fail(true);
    } catch { fail(true); }
    finally {
      remove(false);
      confirm(undefined);
    }
  }
  const filters = (review.length !== 0 || reviewOnly) && <div>
    <select aria-label={w.reviewFilter} value={reviewOnly ? "review" : "all"} disabled={locked}
      onChange={event => { showReview(event.target.value === "review"); select(new Map()); fail(false); }}>
      <option value="all">{w.allIdeas}</option><option value="review">{w.fromReview}</option>
    </select>
    {reviewOnly && chosen.length !== 0 && <button type="button" disabled={locked} onClick={() => confirm(chosen.map(idea => ({ campaign: idea.runId, rev: idea.rev, title: idea.title })))}>{w.removeSelectedIdeas}</button>}
    {failed && <p role="alert">{error ?? w.removeIdeasFailed}</p>}
    {confirming && <Decision title={w.confirmRemoveSelected(confirming.length)} onClose={() => { if (!locked) confirm(undefined); }}>
      <ul>{confirming.map(item => <li key={item.campaign}>{item.title}</li>)}</ul>
      <div data-part="actions">
        <button type="button" disabled={locked} onClick={() => confirm(undefined)}>{w.cancel}</button>
        <button type="button" disabled={locked} onClick={submit}>{w.removeSelectedIdeas}</button>
      </div>
    </Decision>}
  </div>;
  const checkbox = (idea: Idea) => reviewOnly && <input type="checkbox" aria-label={w.selectReviewIdea(idea.title)} disabled={locked}
    checked={selection.get(idea.runId) === idea.rev} onChange={() => toggle(idea)} />;
  return { ideas: reviewOnly ? review : ideas, filters, checkbox };
}
