import { words as w } from "../i18n/ru/pipeline.ts";
import type { Run } from "./port.ts";

type ProjectCheckView = NonNullable<Run["projectCheck"]>;
type CommandEvidence = ProjectCheckView["candidate"];

const labels = {
  pass: w.projectCheckPass,
  fail: w.projectCheckFail,
  preexisting: w.projectCheckPreexisting,
  unavailable: w.projectCheckUnmeasured,
};

export function ProjectCheckResult({ check }: { check: ProjectCheckView }) {
  return <section className="ip-project-check" aria-label={w.projectCheck}>
    <b data-outcome={check.outcome}>{labels[check.outcome]}</b>{check.command && <> <code>{check.command}</code></>}
    {check.reason && <p>{check.reason}</p>}
    <dl>
      <CommandSummary title={w.projectCheckCurrent} evidence={check.candidate}/>
      {check.baseline && <CommandSummary title={w.projectCheckBaseline} evidence={check.baseline}/>}
    </dl>
  </section>;
}

function CommandSummary({ title, evidence: { summary, unavailable, changedPaths, command } }: { title: string; evidence: CommandEvidence }) {
  return <div><dt>{title}</dt><dd>
    {command && <code>{command}</code>}
    {unavailable && !summary.includes(unavailable) && <div>{unavailable}</div>}
    {summary && <pre tabIndex={0} aria-label={title}>{summary}</pre>}
    {changedPaths?.length ? <small>{w.projectCheckChanges(changedPaths.join(", "))}</small> : null}
  </dd></div>;
}

export function RuleCheckResults({ checks }: { checks: Run["ruleChecks"] }) {
  if (!checks?.length) return null;
  return <section aria-label={w.ruleChecks}>
    <strong>{w.ruleChecks}</strong>
    {checks.map(check => <ProjectCheckResult key={check.command} check={check}/>)}
  </section>;
}

export function RuleOffers({ run, openProjectDetails }: { run: Run; openProjectDetails?: (id: string) => void }) {
  if (!run.ruleOffers?.length) return null;
  const project = run.projectId;
  return <div>
    {run.ruleOffers.map(({ id, text }) => <p key={id}>{w.ruleOffer(text)}</p>)}
    {project && openProjectDetails && <button type="button" onClick={() => openProjectDetails(project)}>{w.projectDetails}</button>}
  </div>;
}

export function OutsideReview({ counts }: { counts: Run["outsideReview"] }) {
  return counts && (counts.created > 0 || counts.omitted > 0) ? <p>{w.outsideReview(counts.created, counts.omitted)}</p> : null;
}
