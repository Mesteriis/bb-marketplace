import type { SchemeBlock, SchemeRule } from "../../core/domain/project-scheme.ts";
import { words as w } from "../i18n/ru/pipeline.ts";
import type { Run } from "./port.ts";

type Proposal = Omit<NonNullable<Run["schemeProposal"]>, "ids">;
type Line = {
  status: keyof typeof statuses;
  before?: string;
  after?: string;
  why?: string;
};

const statuses = { added: w.schemeAdded, removed: w.schemeRemoved, changed: w.schemeChanged };

const block = (item: SchemeBlock) => [item.title, item.purpose, ...item.parts].filter(Boolean).join(" · ");
const rule = (item: SchemeRule) => `${item.from} → ${item.to} · ${item.state === "allowed" ? w.schemeAllowed : w.schemeForbidden}`;

function lines<T>(diff: { added: readonly T[]; removed: readonly T[]; changed: readonly { before: T; after: T }[] },
  label: (value: T) => string, reason: (value: T) => string | undefined): Line[] {
  const why = (value: T) => {
    const text = reason(value);
    return text ? { why: text } : {};
  };
  return [
    ...diff.added.map(item => ({ status: "added" as const, after: label(item), ...why(item) })),
    ...diff.removed.map(item => ({ status: "removed" as const, before: label(item), ...why(item) })),
    ...diff.changed.map(({ before, after }) => ({ status: "changed" as const, before: label(before), after: label(after), ...why(after) })),
  ];
}

const styles = `
.scheme-change-line { margin-block:8px; overflow-wrap:anywhere; }
.scheme-change-line strong { display:inline-block; padding:2px 6px; border-radius:4px; background:var(--muted); border-inline-start:3px solid; }
.scheme-change-line[data-scheme-change=added] strong { border-color:var(--scheme-added, #218059); }
.scheme-change-line[data-scheme-change=removed] strong { border-color:var(--scheme-removed, #b94350); }
.scheme-change-line[data-scheme-change=changed] strong { border-color:var(--scheme-changed, #996316); }
.scheme-change-line dl { margin:4px 0 0; display:grid; gap:4px; }
.scheme-change-line dl div { display:grid; grid-template-columns: minmax(4.5rem, max-content) 1fr; gap:8px; }
.scheme-change-line dt { font-weight:500; color:var(--muted-foreground); }
.scheme-change-line dd { margin:0; }
`;

function ChangeLine({ status, before, after, why }: Line) {
  return <li className="scheme-change-line" data-scheme-change={status}>
    <strong>{statuses[status]}</strong>
    <dl>
      {before && <div><dt>{w.schemeBefore}</dt><dd>{before}</dd></div>}
      {after && <div><dt>{w.schemeAfter}</dt><dd>{after}</dd></div>}
      {why && <div><dt>{w.schemeWhy}</dt><dd>{why}</dd></div>}
    </dl>
  </li>;
}

export function SchemeChanges({ proposal }: { proposal: Proposal }) {
  const { diff, conflicts, reasons } = proposal;
  const blocks = lines(diff.blocks, block, item => reasons?.[`block:${item.key}`]);
  const rules = lines(diff.rules, rule, item => reasons?.["rule:" + JSON.stringify([item.from, item.to])] ?? item.why);
  return <>
    <style>{styles}</style>
    {conflicts.length > 0 && <p role="status">{w.schemeConflict} · {conflicts.map(item => item.title).join(", ")}</p>}
    <ul>{[...blocks, ...rules].map((item, index) => <ChangeLine key={index} {...item}/>)}</ul>
  </>;
}

export function SchemeProposal({ proposal }: { proposal: Proposal }) {
  return <details>
    <summary>{w.schemeProposal}</summary>
    <SchemeChanges proposal={proposal}/>
  </details>;
}
