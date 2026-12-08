// A question's fields, drawn with the same controls TreadChat's own UI uses:
// a single choice is a radio list, a multi choice is checkboxes, and text,
// number, date and list fields are TreadChat's inputs. The banner row, the
// side panel and the blocking ask form all draw their fields through this
// component, so a question looks the same wherever it is answered.
import { useMemo, useRef, type KeyboardEvent } from "react";
import type { Value } from "../core/types";
import { Input } from "../ui/components/inputs";
import { DateInput, ListEditor } from "../ui/components/fields";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { UiRuntimeContext, type UiRuntime } from "../ui/runtime";
import type { FieldValue, FieldValues } from "./question-logic";
import type { Field } from "./schema";

export interface QuestionFieldsProps {
  fields: readonly Field[];
  values: Readonly<FieldValues>;
  onChange: (fieldId: string, value: FieldValue) => void;
}

/** TreadChat's controls write through a runtime; here a write is an answer to a field. */
function answerRuntime(write: (name: string, value: Value) => void): UiRuntime {
  return {
    setValue: write,
    run: async () => undefined,
    openFile: null,
    loadImage: null,
    holdHeight: () => () => undefined,
    readText: null,
    loadVideo: null,
    loadAudio: null,
    loadAsset: null,
    superseded: false,
    threadId: null,
    blockKey: null,
  };
}

/** A field's label as shown: a required one says so. */
export function labelOf(field: Field): string {
  return field.required === true ? `${field.label} (required)` : field.label;
}

const LABEL = "text-[13px] leading-5 text-muted-foreground";
const FOCUS = "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
/** Arrow keys inside a radio group move to the next or previous option. */
const STEP: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/** One choice: boxed segments in a row, the picked one marked, so the options do not run together. */
function Segments({ field, label, value, onChange }: { field: Field; label: string; value: string; onChange: (value: string) => void }) {
  const options = field.options ?? [];
  const picked = options.indexOf(value);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
    const from = buttons.indexOf(event.target as HTMLElement);
    if (step === undefined || from < 0) return;
    event.preventDefault();
    const to = (from + step + buttons.length) % buttons.length;
    buttons[to]?.focus();
    onChange(options[to] ?? "");
  };
  return (
    <div className="flex min-w-0 flex-col gap-[8px]" data-field={field.id}>
      <span className={LABEL}>{label}</span>
      <div role="radiogroup" aria-label={label} onKeyDown={move} className="flex min-w-0 flex-wrap gap-[8px]">
        {options.map((option, index) => (
          <button
            key={index}
            type="button"
            role="radio"
            aria-checked={index === picked}
            tabIndex={index === Math.max(0, picked) ? 0 : -1}
            onClick={() => onChange(option)}
            className={cn(
              "flex min-w-0 max-w-full cursor-pointer items-center gap-[10px] rounded-lg border px-[12px] py-[6px] text-left text-sm leading-5 text-foreground transition-colors hover:bg-state-hover",
              index === picked ? "border-primary bg-primary/10" : "border-border",
              FOCUS,
            )}
          >
            <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]", index === picked ? "border-primary" : "border-subtle-foreground")}>
              {index === picked ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
            <span className="min-w-0 break-words">{option}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Several choices: checkboxes in a column, 6 px apart, each row a padded, hoverable target. */
function Boxes({ field, label, value, onChange }: { field: Field; label: string; value: string[]; onChange: (value: string[]) => void }) {
  const options = field.options ?? [];
  const toggle = (option: string) => onChange(value.includes(option) ? value.filter((picked) => picked !== option) : options.filter((candidate) => candidate === option || value.includes(candidate)));
  return (
    <div className="flex min-w-0 flex-col gap-[8px]" data-field={field.id}>
      <span className={LABEL}>{label}</span>
      <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-[6px]">
        {options.map((option, index) => {
          const checked = value.includes(option);
          return (
            <button
              key={index}
              type="button"
              role="checkbox"
              aria-checked={checked}
              onClick={() => toggle(option)}
              className={cn("flex w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-lg px-[10px] py-[7px] text-left text-sm leading-5 text-foreground transition-colors hover:bg-state-hover", FOCUS)}
            >
              <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded border-[1.5px]", checked ? "border-primary bg-primary text-primary-foreground" : "border-subtle-foreground")}>
                {checked ? <Icon name="Check" className="size-3" aria-hidden /> : null}
              </span>
              <span className="min-w-0 break-words">{option}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const asText = (value: FieldValue | undefined): string => (typeof value === "string" ? value : "");
const asList = (value: FieldValue | undefined): string[] => (Array.isArray(value) ? value : []);

export function QuestionFields({ fields, values, onChange }: QuestionFieldsProps) {
  // The runtime is rebuilt only when the fields change, not on every render of a parent that passes a new callback.
  const latest = useRef(onChange);
  latest.current = onChange;
  const runtime = useMemo(
    () =>
      answerRuntime((name, value) => {
        const field = fields.find((candidate) => candidate.id === name);
        if (field === undefined) return;
        if (Array.isArray(value)) latest.current(name, value.map(String));
        else latest.current(name, value === null ? "" : String(value));
      }),
    [fields],
  );
  return (
    <UiRuntimeContext value={runtime}>
      <div className="flex min-w-0 flex-col gap-[18px]">
        {fields.map((field) => {
          const label = labelOf(field);
          const binding = (value: Value) => ({ kind: "binding" as const, name: field.id, value });
          switch (field.type) {
            case "single":
              return <Segments key={field.id} field={field} label={label} value={asText(values[field.id])} onChange={(value) => onChange(field.id, value)} />;
            case "multi":
              return <Boxes key={field.id} field={field} label={label} value={asList(values[field.id])} onChange={(value) => onChange(field.id, value)} />;
            case "date":
              return <DateInput key={field.id} props={{ value: binding(asText(values[field.id])), label }} />;
            case "list":
              return <ListEditor key={field.id} props={{ value: binding(asList(values[field.id])), label }} />;
            case "number":
            case "text":
              return <Input key={field.id} props={{ value: binding(asText(values[field.id])), label }} />;
          }
        })}
      </div>
    </UiRuntimeContext>
  );
}
