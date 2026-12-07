import { Fragment, useId, useState, type ReactNode } from "react";
import { firstError, type LogLine, type LogOutput } from "../../core/logs";
import { useWorkspaceRoot } from "./codeHealthKit";
import { LinkText } from "./log-link";

export function isBuildCommand(command: string | null): boolean {
  return /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?:[:\s]|$)|(?:cargo|go|dotnet|vite|next|bb plugin)\s+build\b|cmake\s+--build\b|(?:make|tsc)(?:\s|$))/.test(command ?? "");
}

function DiagnosticLine({ line, root }: { line: LogLine; root: string | null }) {
  let end = 0;
  return <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
    {line.links.map(link => {
      const prefix = line.text.slice(end, link.start);
      end = link.end;
      return <Fragment key={link.start}>{prefix}<LinkText link={link} text={line.text.slice(link.start, end)} root={root} /></Fragment>;
    })}
    {line.text.slice(end)}
  </div>;
}

function Diagnostic({ output }: { output: LogOutput }) {
  const index = firstError(output.lines);
  // Rust and esbuild often print the location on the indented line after the diagnostic.
  const lines = index < 0 ? output.lines.slice(-6) : [output.lines[index]];
  if (index >= 0) {
    for (const line of output.lines.slice(index + 1, index + 7)) {
      if (!line.text.trim() || (!line.continued && !/^\s/.test(line.text))) break;
      lines.push(line);
    }
  }
  const root = useWorkspaceRoot(lines.some(line => line.links.some(link => link.path.startsWith("/"))));
  return <div className="max-h-48 overflow-auto rounded-md bg-surface-recessed p-2 font-mono text-xs">
    {lines.length ? lines.map(line => <DiagnosticLine key={line.number} line={line} root={root} />) : "No build output."}
  </div>;
}

export function BuildFailure({ command, exit, output, children }: {
  command: string | null; exit: number; output: LogOutput; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const id = useId();
  return <div className="min-w-0">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      className="flex w-full min-w-0 items-center gap-2 rounded text-left text-sm">
      <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      <strong className="shrink-0 text-destructive">Build failed</strong>
      {command && <code className="min-w-0 truncate" title={command}>{command}</code>}
      <span className="shrink-0 text-xs text-muted-foreground">exit {exit}</span>
    </button>
    <div id={id} hidden={!open}>
      {open && <div className="grid min-w-0 gap-2 pt-2">
        <Diagnostic output={output} />
        <button type="button" aria-expanded={full} onClick={() => setFull(!full)} className="justify-self-start text-xs underline">Full build log</button>
        {full && children}
      </div>}
    </div>
  </div>;
}
