import { performanceFindingText, performanceSummaryText } from "../../core/domain/quality-performance.ts";
import { layerFindingText } from "../../core/domain/quality-layers.ts";
import { translationFindingText } from "../../core/domain/quality-i18n.ts";
import { quality as q } from "../i18n/ru/quality.ts";
import { steps } from "../i18n/ru/pipeline.ts";
import type { QualityCodeLanguage } from "../../core/domain/pipeline-checks.ts";
import { unmeasuredLabel } from "../../core/domain/quality-report.ts";
import { limitQualityReport, qualityEntries } from "../../core/domain/quality-report-limits.ts";
import type { Card } from "./port.ts";

type Step = Card["steps"][number];
const VISIBLE_FINDINGS = 50;
const languageName = (language: QualityCodeLanguage): string => language === "other" ? q.other : q.languages[language];
const reasonName = (reason: keyof typeof q.reasons): string => Object.hasOwn(q.reasons, reason) ? q.reasons[reason] : q.unknownReason;

function Missing({ report }: { report: NonNullable<Step["quality"]> }) {
  const { unmeasured, unmeasuredExamples } = report;
  const reasons = [...new Set(unmeasured.map(({ reason, metric, location }) => location ? q.metrics[metric] + " — " + reasonName(reason) : reasonName(reason)))].join(" · ");
  if (unmeasuredExamples) {
    return <p>{q.skipped} · {report.unmeasuredFiles}: <code>{unmeasuredExamples.join(", ")}</code>{reasons && " · " + reasons}</p>;
  }
  if (report.unmeasuredFiles === 0) return <p>{q.limitations} · {reasons}</p>;
  return <><b>{q.skipped}</b>{unmeasured.map((m, i) => <p key={i}>
    {m.location ? <code>{m.location}</code> : languageName(m.language)} · {q.metrics[m.metric]} — {reasonName(m.reason)} · {q.files}: {m.files}
  </p>)}</>;
}

function Finding({ finding: f }: { readonly finding: NonNullable<Step["quality"]>["findings"][number] }) {
  if (f.performance) return <>
    <code>{performanceFindingText(f.performance)}</code>
    <small>{q.kinds[f.kind]}</small>
  </>;
  if (f.layer) return <><code>{layerFindingText(f.path, f.line, f.layer)}</code><small>{q.kinds[f.kind]}</small></>;
  if (f.translation) return <>
    <code>{translationFindingText(f.path, f.symbol, f.translation.locale, f.translation.rule)}</code>
    <small>{q.kinds[f.kind]}</small>
  </>;
  return <>
    <code>{f.path}:{f.line} — {f.value} {q.of} {f.limit}</code>
    <small>{q.kinds[f.kind]} · {q.metrics[f.metric]}{f.symbol && " · " + f.symbol}{f.base !== null && " (" + q.before + " " + f.base + ")"}</small>
  </>;
}

export function QualityReport({ step }: { step: Step }) {
  const report = step.quality;
  if (!report) return <small>{step.state === "pass" ? q.empty : steps[step.state]}</small>;
  const { findings, measured, unmeasured, syntaxErrors = [] } = report;
  const incomplete = step.state === "unmeasured";
  const observed = report.mode === "observe";
  const debt = findings.filter(f => f.kind === "debt").length;
  const advisory = findings.filter(f => f.kind === "waived" || f.kind === "remark").length;
  const remarks = advisory + (observed ? syntaxErrors.length : 0);
  const violations = findings.length - debt - advisory + (observed ? 0 : syntaxErrors.length);
  const skipped = incomplete ? 0 : (report.unmeasuredFiles ?? unmeasured.reduce((n, item) => n + item.files, 0));
  const storedTotal = findings.length + syntaxErrors.length;
  const findingsTotal = Math.max(report.findingsTotal ?? 0, storedTotal);
  const visible = limitQualityReport(report, VISIBLE_FINDINGS);
  const shown = qualityEntries(visible.findings, visible.syntaxErrors ?? []);
  const hidden = findingsTotal - shown.length;
  const groups = findingsTotal > storedTotal
    ? [[q.findings, findingsTotal], [q.skipped, skipped]]
    : [[q.violations, violations], [q.kinds.debt, debt], [q.remarks, remarks], [q.skipped, skipped]];
  const counts = groups.filter(([, count]) => count !== 0);
  return <div style={{overflowWrap:"anywhere", marginBlock:".4em"}}>
    {step.state === "fail" && <b>{q.returned}</b>}
    <details open={step.state === "fail"}>
      <summary style={{cursor:"pointer"}}>
        {incomplete ? unmeasuredLabel(report.unmeasuredFiles) : !counts.length && (measured.length || report.performance?.length ? q.clean : q.empty)}
        {counts.map(([label, count]) => <span key={label} style={{display:"inline-block",marginRight:".8em"}}>
          {label} · {count}
        </span>)}
      </summary>
      <small>{report.policy === "repository" ? q.repo : q.pipeline} · {q.modes[report.mode]}</small>
      {incomplete && unmeasured.length === 0 && <p>{q.reasons.tool_error}</p>}
      {visible.performance?.map(item => <p key={item.scenario}>{performanceSummaryText(item)}</p>)}
      {shown.map(entry => entry.kind === "syntax"
        ? <p key={entry.path}>{observed && q.kinds.remark + ": "}<code>{entry.path}</code> — {q.reasons.parse_error}</p>
        : <div key={entry.finding.id} style={{marginTop:".6em"}}><Finding finding={entry.finding} /></div>)}
      {hidden > 0 && <p>{q.hiddenFindings}: {hidden}</p>}
      {!!unmeasured.length && <div style={{color:"var(--muted-foreground)", marginTop:".6em"}}>
        <Missing report={visible} />
      </div>}
      {!!visible.measured.length && <div style={{marginTop:".6em"}}>
        <b>{q.measured}</b>
        {visible.measured.map((m,i)=><small key={i}>{m.metric !== "i18n" && languageName(m.language) + " · "}{q.metrics[m.metric]} · {q.files}: {m.files}</small>)}
      </div>}
    </details>
  </div>;
}
