import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { canAttestProvider } from "../../core/domain/executor-providers.ts";
import { quality as q } from "../i18n/ru/quality.ts";
import { issuesOf, type Issue } from "./issue.ts";
import { useEffect, useRef, useState } from "react";
import { Decision } from "../kit/decision.tsx";
import { BuiltinNotices } from "../pipeline/builtin.tsx";
import { builtin, editor as t, words as w, errors } from "../i18n/ru/pipeline.ts";
import type { PipelinePort, Definition, PipelineCatalog, Draft } from "../pipeline/port.ts";
import type { RosterPort } from "../ports.ts";
import { style } from "../pipeline/style.ts";
import { definitionCommand, blank } from "./definition.ts";
import { Scheme } from "./scheme.tsx";
import type { Options } from "./stage-form.tsx";

const css = `
.ip .ip-editor{display:grid;grid-template-columns: minmax(180px,1fr) minmax(285px,2fr) minmax(340px,1.65fr);gap:1em;min-height:0;flex:1}
.ip .ip-editor :is(nav,fieldset,.ip-side){display:flex;flex-direction:column;gap:.7em;border:1px solid var(--border);padding:1em;border-radius:14px;min-width:0;background:var(--glass);overflow:auto}
.ip .ip-editor .ip-side fieldset{border:none;padding:0;background:none}
.ip .ip-editor :is(nav,fieldset)>*{flex:none}
.ip .ip-editor .ip-stage{text-align:left}
.ip .ip-editor button[aria-pressed=true]{border-color:var(--blue);background:color-mix(in srgb,var(--blue) 12%,transparent)}
.ip .ip-editor label:not(:has(input[type=checkbox])){display:grid;gap:.25em;min-width:0}
.ip .ip-editor .ip-assign{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:6px}
.ip .ip-assign label:nth-child(2){grid-column:span 2}
.ip .ip-assign button{grid-area:1/2}
.ip .ip-check{display:grid;gap:.45em;border-top:1px solid var(--border);padding:.5em 0}
.ip .ip-check b{flex:1}
.ip .ip-assign :is(select,button){padding-inline:.25em;font-size:.92em}
.ip .ip-editor .ip-actions label{flex:1}
@container(max-width:900px){.ip .ip-editor{display:flex;flex-direction:column;min-height:auto}.ip .ip-editor :is(nav,fieldset,.ip-side){overflow:visible}}
`;
const drafts = new WeakMap<PipelinePort, Definition>();
const readFailure = (error: unknown) =>
  error instanceof Error && error.message === "catalog_unavailable" ? errors.catalog_unavailable : w.failed;

export type LeaveGuard = { current: ((leave: () => void) => void) | null };
export function Pipelines({
  beforeLeave,
  port,
  roster,
  active,
}: {
  beforeLeave?: LeaveGuard;
  port: PipelinePort;
  roster: Pick<RosterPort, "roles" | "models">;
  active: boolean;
}) {
  const [catalog, list] = useState<PipelineCatalog>();
  const rows = catalog?.pipelines;
  const [options, sources] = useState<Options>();
  const [d, set] = useState<Definition | undefined>(() => drafts.get(port));
  const [issues, report] = useState<Issue[]>([]);
  const [discard, confirmDiscard] = useState(() => drafts.has(port));
  const [preview, showPreview] = useState(false);
  const [detailFailed, detailFail] = useState<string>();
  const [dirty, change] = useState(() => drafts.has(port));
  const [failed, fail] = useState<string>();
  const [busy, lock] = useState(false);
  const [error, warn] = useState<string>();
  const [modal, ask] = useState<"copy" | "archive">();
  const [name, rename] = useState("");
  const [reload, retry] = useState(0);
  const sequence = useRef(0);
  const sending = useRef(false);
  const selected = useRef<string | undefined>(d?.pipelineId);
  useEffect(() => {
    if (!dirty || !d) {
      drafts.delete(port);
      return;
    }
    drafts.set(port, d);
    const leave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    addEventListener("beforeunload", leave);
    return () => removeEventListener("beforeunload", leave);
  }, [port, d, dirty]);
  const pendingLeave = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!beforeLeave || !active || !dirty) return;
    beforeLeave.current = (leave) => {
      if (sending.current) return;
      pendingLeave.current = leave;
      confirmDiscard(true);
    };
    return () => { beforeLeave.current = null; };
  }, [beforeLeave, active, dirty]);
  function keepEditing() {
    pendingLeave.current = null;
    confirmDiscard(false);
  }
  function abandon() {
    pendingLeave.current?.();
    pendingLeave.current = null;
    drafts.delete(port);
    confirmDiscard(false);
    change(false);
    report([]);
    warn(undefined);
    const id = d?.pipelineId || rows?.[0]?.pipelineId;
    if (id) void load(id);
    else {
      set(undefined);
      selected.current = undefined;
    }
    retry((n) => n + 1);
  }
  async function load(id: string, version?: number) {
    showPreview(false);
    const current = ++sequence.current;
    selected.current = id;
    set(undefined);
    detailFail(undefined);
    report([]);
    warn(undefined);
    change(false);
    try {
      const def = await port.pipeline(id, version);
      if (current === sequence.current) {
        set(def);
        if (version === undefined)
          list((old) =>
            old && { ...old, pipelines: old.pipelines.map((row) => (row.pipelineId === id ? { ...row, version: def.version, name: def.name, state: def.state } : row)) },
          );
      }
    } catch (error) {
      if (current === sequence.current) detailFail(readFailure(error));
    }
  }
  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = async () => {
      try {
        const [data, roles, models] = await Promise.all([
          port.pipelines(), roster.roles().catch(() => null), roster.models().catch((error: unknown) => error instanceof Error ? error : Error(w.failed)),
        ]);
        if (!live) return;
        list(data);
        const pipes = data.pipelines;
        if (models instanceof Error) throw models;
        if (!models) throw Error("catalog_unavailable");
        if (!roles) throw Error();
        sources({ roles, models: models.filter(({ providerId }) => canAttestProvider(providerId)) });
        fail(undefined);
        if (selected.current === undefined && pipes.length) void load(pipes[0].pipelineId);
      } catch (error) {
        if (live) fail(readFailure(error));
      }
    };
    void refresh();
    return () => {
      live = false;
    };
  }, [active, port, roster, reload]);
  function create() {
    ++sequence.current;
    selected.current = "";
    warn(undefined);
    change(true);
    set({
      pipelineId: "",
      name: "",
      version: 0,
      versions: [],
      state: "active",
      stages: [blank()],
      limits: { cards: 30, runHours: 8 },
    });
  }
  async function previewBuiltin(current: Definition) {
    lock(true);
    warn(undefined);
    try {
      const builtin = await port.pipeline(current.pipelineId, undefined, true);
      set({ ...current, stages: builtin.stages, limits: builtin.limits });
      showPreview(true);
      report([]);
      change(true);
    } catch (error) {
      warn(readFailure(error));
    } finally {
      lock(false);
    }
  }
  async function submit(draft: Draft) {
    if (sending.current) return;
    sending.current = true;
    lock(true);
    warn(undefined);
    report([]);
    try {
      const answer = await port.send(draft).catch(() => ({ ok: false as const, code: "no_reply", params: undefined }));
      if (!answer.ok) {
        report(issuesOf(answer.params?.issues));
        const count = answer.params?.runs;
        warn(answer.code === "pipeline_has_runs" && typeof count === "number"
          ? builtin.unfinished + count + ". " + errors.pipeline_has_runs
          : errors[answer.code] ?? errors.fallback);
        if (["unknown", "no_reply", "version_conflict"].includes(answer.code)) {
          const fresh = await port.pipelines();
          list(fresh);
          if (answer.code !== "version_conflict") {
            const match = fresh.pipelines.find((p) => p.pipelineId === d?.pipelineId);
            warn(errors.checked + (match ? " " + w.version + " " + match.version : ""));
          }
        }
        return;
      }
      ask(undefined);
      change(false);
      const id = answer.id || d?.pipelineId;
      if (id) await load(id);
      else {
        selected.current = undefined;
        set(undefined);
      }
      retry((n) => n + 1);
    } catch {
      warn(errors.unknown);
    } finally {
      lock(false);
      sending.current = false;
    }
  }
  const row = rows?.find((r) => r.pipelineId === d?.pipelineId);
  const outdated = !!row && !!d && row.version > d.version;
  const fixed = d?.pipelineId === INTRODUCTION_PIPELINE;
  const locked = d?.state === "archived" || row?.state === "archived" || (!dirty && outdated);
  return (
    <div className="ip">
      <style>{style + css}</style>
      <div className="ip-bar">
        <h2>{w.pipelines}</h2>
        {dirty && <em>{t.unsaved}</em>}
        {d?.pipelineId && (
          <>
            <select
              aria-label={w.version}
              value={d.version}
              disabled={dirty || busy}
              onChange={(e) => load(d.pipelineId, Number(e.target.value))}
            >
              {d.versions.map((v) => (
                <option key={v} value={v}>
                  {w.version} {v}
                </option>
              ))}
            </select>
            <button
              disabled={busy || dirty || fixed}
              title={fixed ? t.introductionFixed : undefined}
              onClick={() => {
                rename("");
                ask("copy");
              }}
            >
              {t.copy}
            </button>
            {!locked && (
              <button disabled={dirty || busy} onClick={() => ask("archive")}>
                {t.archive}
              </button>
            )}
          </>
        )}
        {fixed && <small>{t.introductionFixed}</small>}
        <button disabled={dirty || busy || !options} onClick={create}>
          ＋ {t.new}
        </button>
      </div>
      {d && row?.builtinNewer && !locked && <div className="ip-actions">
        {preview ? q.viewing : <>{q.newer}
          <button disabled={busy || dirty} onClick={() => previewBuiltin(d)}>{q.preview}</button>
        </>}
      </div>}
      <BuiltinNotices builtin={catalog?.builtin} gaps={catalog?.builtinGaps} />
      {outdated && !dirty && (
        <button onClick={() => load(row!.pipelineId)}>
          {t.restore} · {row!.version}
        </button>
      )}
      {discard && active && (
        <Decision title={errors.discardQuestion} onClose={keepEditing}>
          <div data-part="actions">
            <button onClick={keepEditing}>{w.resume}</button>
            <button onClick={abandon}>{errors.confirm}</button>
          </div>
        </Decision>
      )}
      {(failed || detailFailed) && (
        <p role="alert">
          {detailFailed ?? failed}
          <button
            onClick={() => {
              retry((n) => n + 1);
              if (selected.current && !dirty) void load(selected.current);
            }}
          >
            {(detailFailed ?? failed) === errors.catalog_unavailable ? w.retry : t.again}
          </button>
        </p>
      )}
      <div className="ip-editor">
        <nav>
          {rows
            ? rows.length
              ? rows.map((r) => (
                  <button
                    key={r.pipelineId}
                    className="ip-stage"
                    disabled={busy || dirty}
                    aria-pressed={d?.pipelineId === r.pipelineId}
                    onClick={() => load(r.pipelineId)}
                  >
                    <b>{r.name}</b>
                    <small title={r.state === "active" ? t.activeHint : undefined}>
                      {r.state === "archived"
                        ? t.archived
                        : t.stages + " · " + r.stageCount + "　" + t.active + " · " + r.activeRuns}
                    </small>
                  </button>
                ))
              : !failed && t.empty
            : !failed && w.loading}
        </nav>
        {d && options ? (
          <Scheme
            key={d.pipelineId + ":" + d.version + ":" + preview}
            d={d}
            options={options}
            edit={(next) => {
              report([]);
              change(true);
              set(next);
              warn(undefined);
            }}
            save={() => submit(definitionCommand(d))}
            cancel={() => (dirty ? confirmDiscard(true) : abandon())}
            issues={issues}
            busy={busy}
            locked={locked}
            error={error}
          />
        ) : (
          !failed && !detailFailed && !!rows?.length && w.loading
        )}
      </div>
      {modal && d && (
        <Decision
          title={t[modal]}
          onClose={() => {
            if (!busy) ask(undefined);
          }}
        >
          <p>{d.name}</p>
          {modal === "copy" && (
            <label>
              {t.name}
              <input value={name} onChange={(e) => rename(e.target.value)} />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <div data-part="actions">
            <button disabled={busy} onClick={() => ask(undefined)}>
              {w.cancel}
            </button>
            <button
              disabled={busy || (modal === "copy" && !name.trim())}
              onClick={() =>
                submit({
                  name: "pipeline." + modal,
                  scope: {},
                  payload: { pipeline_id: d.pipelineId, ...(modal === "copy" ? { name: name.trim() } : {}) },
                })
              }
            >
              {t[modal]}
            </button>
          </div>
        </Decision>
      )}
    </div>
  );
}
