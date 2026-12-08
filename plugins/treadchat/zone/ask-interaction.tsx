// The blocking question: `ask_owner` with `wait: true` asks BB to show this in
// place of the composer. The agent cannot go on without the answer, so
// nothing is staged: Submit hands the values back as { [fieldId]: answer },
// Cancel gives the question up. The fields are the very ones the banner and
// the side panel draw.
import { useId, useMemo, useState } from "react";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { emptyValues, missingRequired, type FieldValue, type FieldValues } from "./question-logic";
import { QuestionFields } from "./question-fields";
import { itemSchema } from "./schema";

export const ASK_RENDERER = "treadchat-ask";

export function AskInteraction({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const parsed = useMemo(() => itemSchema.safeParse(interaction.payload), [interaction.payload]);
  const item = parsed.success && parsed.data.question !== undefined ? parsed.data : null;
  const fields = item?.question?.fields ?? [];
  const [values, setValues] = useState<FieldValues>(() => emptyValues(fields));
  const [busy, setBusy] = useState(false);
  const missing = missingRequired(fields, values);
  const needId = useId();

  const finish = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={interaction.title}
      className="flex min-w-0 flex-col gap-3 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (item !== null && missing.length === 0 && !busy) void finish(() => submit(values));
      }}
    >
      <h2 className="text-sm font-medium text-foreground">{item?.title ?? interaction.title}</h2>
      {item === null ? (
        <p className="text-sm text-muted-foreground">This question cannot be shown. Cancel it to let the agent go on.</p>
      ) : (
        <QuestionFields fields={fields} values={values} onChange={(id: string, value: FieldValue) => setValues((current) => ({ ...current, [id]: value }))} />
      )}
      {missing.length === 0 ? null : (
        <p id={needId} className="text-xs text-muted-foreground">
          Still needed: {missing.map((field) => field.label).join(", ")}
        </p>
      )}
      <div className="flex gap-2">
        {item === null ? null : (
          <Button type="submit" size="sm" disabled={busy || missing.length > 0} aria-describedby={missing.length > 0 ? needId : undefined}>
            Submit
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void finish(cancel)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
