import type { QualityStep } from "../../core/domain/pipeline-checks.ts";
import { quality as q } from "../i18n/ru/quality.ts";
import { bounds, invalid } from "./quality.ts";

export function QualityForm({step, edit}: {step: QualityStep; edit: (next: QualityStep) => void}) {
  const { limits, byLanguage } = step;
  function field(key: keyof typeof bounds, label: string, language?: string) {
    const value = language ? byLanguage[language]?.complexity ?? null : limits[key];
    const [min,max] = bounds[key];
    function change(next: number | null) {
      if (!language) return edit({...step, limits:{...limits, [key]:next}});
      const updated = {...byLanguage};
      if (next === null) delete updated[language];
      else updated[language] = {complexity:next};
      edit({...step, byLanguage:updated});
    }
    return <label key={language ?? key}>
      {label}
      <input type="number" min={min} max={max} value={value ?? ""} aria-invalid={invalid(key,value)}
        placeholder={language ? q.default : min+"–"+max}
        onChange={e=>change(e.target.value === "" ? null : e.target.valueAsNumber)}/>
      {invalid(key,value) && <small role="alert">{q.range} {min}–{max}</small>}
    </label>;
  }
  const languages = Object.entries(q.languages).filter(([id])=>id!=="go");
  return <>
    <label>{q.mode}
      <select value={step.mode} onChange={e=>edit({...step,mode:e.target.value as QualityStep["mode"]})}>
        {Object.entries(q.modes).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    <fieldset>
      <legend>{q.general}</legend>
      <small>{q.off}</small>
      {field("complexity",q.metrics.complexity)}
      {field("functionLines",q.metrics.function_lines)}
      {field("fileLines",q.metrics.file_lines)}
    </fieldset>
    <fieldset>
      <legend>{q.language}</legend>
      <small>{q.inherit}</small>
      {field("complexity","Go · "+q.metrics.complexity,"go")}
      <details>
        <summary>{q.other}</summary>
        {languages.map(([id,name])=>field("complexity",name,id))}
      </details>
    </fieldset>
  </>;
}
