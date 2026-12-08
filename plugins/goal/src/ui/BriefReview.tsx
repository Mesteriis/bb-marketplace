import React, { useId } from "react";
import { Button } from "@/components/ui/button";
import type { Report } from "../core/brief-review";

type Props = {
  revision: number;
  report: Report;
  providerId: string;
  model: string;
  onEditCriteria?: () => void;
};

export function BriefReview({
  revision,
  report,
  providerId,
  model,
  onEditCriteria,
}: Props) {
  const group = useId();
  return (
    <section
      aria-label="Ревью брифа"
      className="min-w-0 space-y-3 border-t border-border pt-4 text-foreground"
    >
      <header className="space-y-2">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <strong className="font-semibold text-foreground">
            Ревью {providerId}
          </strong>
          <span>v{revision}</span>
          {model && <span className="break-all">{model}</span>}
        </p>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
          <h3 className="text-xl font-semibold leading-tight tracking-tight">
            {report.verdict === "ready"
              ? "Готов к согласованию"
              : "Нужны правки"}
          </h3>
          {report.gaps.length > 0 && (
            <small className="text-xs text-muted-foreground">
              Замечания · {report.gaps.length}
            </small>
          )}
        </div>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
          {report.reason}
        </p>
      </header>
      {report.gaps.map((gap, index) => (
        <details
          key={index}
          name={group}
          open={index === 0}
          className="group min-w-0 rounded-lg border border-border bg-card open:border-ring/50"
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
              {String(index + 1).padStart(2, "0")}
            </span>
            <span className="hidden group-open:inline">Замечание</span>
            <span className="line-clamp-2 min-w-0 break-words group-open:hidden">
              {gap}
            </span>
            <span
              aria-hidden="true"
              className="ml-auto mr-1 size-2 shrink-0 rotate-45 border-b border-r border-current text-muted-foreground group-open:rotate-[225deg]"
            />
          </summary>
          <div className="space-y-1 px-3 pb-2">
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
              {gap}
            </p>
            {onEditCriteria && (
              <Button
                type="button"
                size="sm"
                variant="link"
                className="px-0"
                onClick={onEditCriteria}
              >
                Уточнить критерии
              </Button>
            )}
          </div>
        </details>
      ))}
      <div className="divide-y divide-border border-y border-border">
        {[
          ["Контраргумент модели", report.counterargument],
          ["Минимальная проверка", report.check],
        ].map(([label, text]) => (
          <details key={label}>
            <summary className="cursor-pointer py-2 text-sm font-medium focus-visible:outline-ring">
              {label}
            </summary>
            <p className="whitespace-pre-wrap break-words pb-3 text-sm leading-relaxed">
              {text}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
