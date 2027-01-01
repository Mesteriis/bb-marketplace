import { reportsFailedChecks } from "../../core/domain/check-outcome.ts";
import { words as w } from "../i18n/ru/pipeline.ts";
import type { Card } from "./port.ts";

type Check = NonNullable<Card["steps"][number]["commands"]>[number];

type Digest = NonNullable<Check["digest"]>;

function counters(digest: Digest): string {
  const { passed, failed, skipped, warnings } = digest;
  if (digest.unit === "tests" && passed === 0 && failed === 0 && !skipped) return w.checkNone;
  const counts = [[w.checkPassed, passed], [w.checkFailed, failed], [w.checkSkipped, skipped], [w.checkWarnings, warnings]] as const;
  return counts.filter(([, count]) => count !== null).map(([label, count]) => `${label} ${count}`).join(", ");
}

function DigestOutput({ digest, tail }: { digest: Digest; tail: string }) {
  const failures = [...digest.failures, ...digest.more.map(name => ({ name, text: "" }))];
  return <>
    {digest.tool === null && <small>{w.checkLines(digest.lines)}</small>}
    {failures.length > 0 && <ul className="ip-check-failures">{failures.map(({ name, text }, i) =>
      <li key={i}><strong>{name}</strong>{text !== "" && <pre>{text}</pre>}</li>)}</ul>}
    {digest.hidden > 0 && <p>{w.checkHidden(digest.hidden)}</p>}
    <details className="ip-check-tail"><summary>{w.checkTail}</summary><pre>{tail}</pre></details>
  </>;
}

function OutcomeIcon({ passed, warning }: { passed: boolean; warning: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {warning ? <path d="M10 2.5 18 17H2L10 2.5ZM10 8v3.5m0 2.8v.2"/> : <>
      <circle cx="10" cy="10" r="8"/>
      <path d={passed ? "M6 10l3 3 5-6" : "M7 7l6 6m0-6l-6 6"}/>
    </>}
  </svg>;
}

function outcome(check: Check, warning: boolean): string {
  if (warning) return w.checkMismatch;
  if (check.exitCode !== null) return w.exit + " " + check.exitCode;
  return check.timedOut ? w.timeout : w.notStarted;
}

export function CommandOutput({check,selected}: {check: Check;selected?:boolean}) {
  const succeeded = check.exitCode === 0 && !check.timedOut;
  const warning = succeeded && reportsFailedChecks(check.digest);
  const passed = succeeded && !warning;
  const result = outcome(check, warning);
  const counts = check.digest && counters(check.digest);
  return <details className="ip-command" open={selected || undefined}>
    <summary>
      <span className="ip-check-title"><code>{check.command}</code>{counts && <small>{counts}</small>}</span>
      <span role="img" aria-label={result} title={result} data-passed={passed} data-warning={warning}>
        <span className="ip-result-label"> · {result}</span>
        <OutcomeIcon passed={passed} warning={warning}/>
      </span>
    </summary>
    <small>{result} · {check.durationMs} {w.ms}</small>
    {check.digest === undefined ? <pre>{check.tail}</pre> : <DigestOutput digest={check.digest} tail={check.tail}/>}
  </details>;
}

export function PreviousCheckFailures({ names }: { names: readonly string[] }) {
  return <div role="status">
    <strong>{w.cardCheckPreexisting}</strong>
    <ul className="ip-check-failures">{names.map(name => <li key={name}>{name}</li>)}</ul>
  </div>;
}
