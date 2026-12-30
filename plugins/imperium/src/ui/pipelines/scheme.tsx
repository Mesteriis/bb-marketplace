import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import type { Issue } from "./issue.ts";
import { useState } from "react";
import { editor as t, kinds, words as w } from "../i18n/ru/pipeline.ts";
import type { Definition, Stage } from "../pipeline/port.ts";
import { problemAt, blank } from "./definition.ts";
import { StageForm, Count, type Options } from "./stage-form.tsx";

export function Scheme({
  d,
  issues,
  options,
  edit,
  save,
  cancel,
  locked,
  busy,
  error,
}: {
  d: Definition;
  issues: Issue[];
  options: Options;
  edit: (d: Definition) => void;
  save: () => void;
  cancel: () => void;
  locked: boolean;
  busy: boolean;
  error?: string;
}) {
  const fixed = d.pipelineId === INTRODUCTION_PIPELINE;
  const [index, select] = useState(0);
  const at = Math.min(index, d.stages.length - 1);
  const stage = d.stages[at];
  const problems = d.stages.map((_, i) => problemAt(d.stages, i));
  function update(stages: Stage[], next: number) {
    edit({ ...d, stages });
    select(next);
  }
  function move(offset: number) {
    const stages = d.stages.slice();
    stages.splice(at, 1);
    stages.splice(at + offset, 0, stage);
    update(stages, at + offset);
  }
  return (
    <>
      <fieldset disabled={busy}>
        <label>
          {t.name}
          <input disabled={locked} value={d.name} onChange={(e) => edit({ ...d, name: e.target.value })} />
        </label>
        {d.stages.map((s, i) => (
          <button className="ip-stage" key={s.key} aria-pressed={i === at} onClick={() => select(i)}>
            <b>
              {i + 1}　{s.title || kinds[s.kind]}
            </b>
            <small>
              {s.roles.map((r) => r.roleTitle).join(", ")} {s.produces && " → " + s.produces}
            </small>
            {issues
              .filter((item) => item.key === s.key)
              .map((item, j) => (
                <small key={j} role="alert">
                  {item.text}
                </small>
              ))}
            {problems[i] && <small role="alert">{problems[i]}</small>}
          </button>
        ))}
        {!locked && (
          <>
            <button disabled={fixed} onClick={() => update([...d.stages, blank()], d.stages.length)}>＋ {t.add}</button>
            {issues.filter(item => !d.stages.some(s => s.key === item.key)).map((item,i) =>
              <span role="alert" key={i}>{item.text}</span>)}
            <div className="ip-actions">
              <Count max={500} title={t.cards} value={d.limits.cards} set={(cards) => edit({ ...d, limits: { ...d.limits, cards } })} />
              <Count
                max={168}
                title={t.hours}
                value={d.limits.runHours}
                set={(runHours) => edit({ ...d, limits: { ...d.limits, runHours } })}
              />
            </div>
            <p>{t.keep}</p>
          </>
        )}
      </fieldset>
      <div className="ip-side">
        {stage && (
          <fieldset disabled={locked || busy}>
            <h3>{stage.title || kinds[stage.kind]}</h3>
            <StageForm
              issues={issues.filter((item) => item.key === stage.key)}
              s={stage}
              set={(p) =>
                update(
                  d.stages.map((s, i) => (i === at ? { ...s, ...p } : s)),
                  at,
                )
              }
              fixed={fixed}
              options={options}
              problem={problems[at]}
            />
            <div className="ip-actions">
              <button disabled={fixed || !at} onClick={() => move(-1)}>
                {t.up}
              </button>
              <button disabled={fixed || at === d.stages.length - 1} onClick={() => move(1)}>
                {t.down}
              </button>
              <button
                disabled={fixed}
                onClick={() =>
                  update(
                    d.stages.filter((_, i) => i !== at),
                    Math.max(0, at - 1),
                  )
                }
              >
                {t.remove}
              </button>
            </div>
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        {!locked && (
          <div className="ip-actions">
            <button disabled={busy} onClick={cancel}>
              {w.cancel}
            </button>
            <button
              className="ip-primary"
              disabled={
                busy ||
                !d.name.trim() ||
                !stage ||
                problems.some(Boolean) ||
                d.limits.cards > 500 || d.limits.runHours > 168 ||
                !Object.values(d.limits).every((n) => Number.isInteger(n) && n > 0)
              }
              onClick={save}
            >
              {t.save} {d.version + 1}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
