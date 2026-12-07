// A question's fields, drawn with the same controls TreadChat's own UI uses:
// a single choice is a radio list, a multi choice is checkboxes, and text,
// number, date and list fields are TreadChat's inputs. The banner row, the
// side panel and the blocking ask form all draw their fields through this
// component, so a question looks the same wherever it is answered.
import { useMemo, useRef } from "react";
import type { Value } from "../core/types";
import { Checklist, Input } from "../ui/components/inputs";
import { DateInput, ListEditor, Radio } from "../ui/components/fields";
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
      <div className="flex min-w-0 flex-col gap-3">
        {fields.map((field) => {
          const label = labelOf(field);
          const binding = (value: Value) => ({ kind: "binding" as const, name: field.id, value });
          switch (field.type) {
            case "single":
              return <Radio key={field.id} props={{ value: binding(asText(values[field.id]) || null), options: field.options ?? [], label }} />;
            case "multi":
              return <Checklist key={field.id} props={{ value: binding(asList(values[field.id])), options: field.options ?? [], label }} />;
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
