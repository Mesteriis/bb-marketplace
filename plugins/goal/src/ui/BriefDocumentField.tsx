import React from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { fields } from "./BriefEditor";

export type DocumentField = "outcome" | "criteria";

type Props = {
  field: DocumentField;
  value: string;
  edit?: () => void;
  change?: (value: string) => void;
};

export function BriefDocumentField({ field, value, edit, change }: Props) {
  const title = fields[field];
  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-1">
        <h3 className="text-base font-semibold leading-tight">{title}</h3>
        {edit && (
          <Button
            type="button"
            size="icon"
            className="size-7 text-muted-foreground"
            variant="ghost"
            aria-label={`Изменить ${title.toLowerCase()}`}
            onClick={edit}
          >
            <Icon name="Edit" className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      {change ? (
        <textarea
          autoFocus
          aria-label={title}
          value={value}
          onChange={(event) => change(event.target.value)}
          maxLength={8000}
          rows={5}
          className="block w-full resize-y rounded-md border border-input bg-background px-2.5 py-2 text-sm leading-relaxed focus-visible:outline-ring"
        />
      ) : (
        <p className="whitespace-pre-wrap text-sm leading-relaxed">
          {value || "Критерии пока не заданы."}
        </p>
      )}
    </section>
  );
}
