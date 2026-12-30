import { words as w } from "../i18n/ru/pipeline.ts";
import type { Card } from "./port.ts";

type Check = NonNullable<Card["steps"][number]["commands"]>[number];

export function CommandOutput({check,selected}: {check: Check;selected?:boolean}) {
  const result = check.exitCode === null
    ? check.timedOut ? w.timeout : w.notStarted
    : w.exit + " " + check.exitCode;
  const passed = check.exitCode === 0;
  return <details className="ip-command" open={selected || undefined}>
    <summary>
      <code>{check.command}</code>
      <span role="img" aria-label={result} title={result} data-passed={passed}>
        <span className="ip-result-label"> · {result}</span>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <circle cx="10" cy="10" r="8"/>
          <path d={passed ? "M6 10l3 3 5-6" : "M7 7l6 6m0-6l-6 6"}/>
        </svg>
      </span>
    </summary>
    <small>{result} · {check.durationMs} {w.ms}</small>
    <pre>{check.tail}</pre>
  </details>;
}
