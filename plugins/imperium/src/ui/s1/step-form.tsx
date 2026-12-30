// The two steps that take input (P4-14): a criterion with its expectation (`criteria.modify`) and who takes the task
// (`task.assign`). The form only collects; every rule is checked by the operation.
import { useState, type FormEvent } from "react";
import { Choice, pairKey, useFirstPairFocus, useOptions } from "../board/assign-dialog.tsx";
import { boardT } from "../board/card.tsx";
import { DialogFrame } from "../board/dialog.tsx";
import type { StepPort } from "../ports.ts";
import { stepsOf, type CriterionValues } from "./step-commands.ts";
import type { S1Translator } from "./text.ts";

export type FormStep = "criterion" | "assign";

export const isFormStep = (step: string): step is FormStep => step === "criterion" || step === "assign";

interface FormProps {
  readonly t: S1Translator;
  readonly port: StepPort;
  readonly taskId: string;
  /** The body of the command; the caller adds the target and closes the form. */
  readonly onSend: (input: unknown) => void;
  readonly onClose: () => void;
}

const KINDS = ["exists", "contains", "sha256"] as const;
const EMPTY: CriterionValues = { text: "", path: "", kind: "exists", value: "" };

/** «The file exists» takes no value; the others are nothing without one. */
function bodyOf({ text, path, kind, value }: CriterionValues) {
  if (text.trim() === "" || path.trim() === "" || (kind !== "exists" && value === "")) return undefined;
  return { change: "add", text, check: { path, expect: kind === "exists" ? { kind } : { kind, value } } };
}

function CriterionForm({ t, port, taskId, onSend, onClose }: FormProps) {
  const drafts = stepsOf(port).criteria;
  const [values, setValues] = useState(() => drafts.get(taskId) ?? EMPTY);
  const change = (name: keyof CriterionValues) => (event: { target: { value: string } }) => {
    const next = { ...values, [name]: event.target.value };
    drafts.set(taskId, next);
    setValues(next);
  };
  const body = bodyOf(values);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (body !== undefined) onSend(body);
  };
  return (
    <DialogFrame title={t("s1.form.criterion.title")} onClose={onClose}>
      <form onSubmit={onSubmit}>
        <label data-part="field">{t("s1.form.criterion.text")}<input value={values.text} onChange={change("text")} /></label>
        <label data-part="field">{t("s1.form.criterion.path")}<input value={values.path} onChange={change("path")} /></label>
        <label data-part="field">
          {t("s1.form.criterion.kind")}
          <select value={values.kind} onChange={change("kind")}>
            {KINDS.map((kind) => <option key={kind} value={kind}>{t(`s1.form.criterion.${kind}`)}</option>)}
          </select>
        </label>
        {values.kind === "exists" ? null : <label data-part="field">{t("s1.form.criterion.value")}<input value={values.value} onChange={change("value")} /></label>}
        <p>{t("s1.form.criterion.hint")}</p>
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" aria-disabled={body === undefined}>{t("s1.form.criterion.submit")}</button>
        </div>
      </form>
    </DialogFrame>
  );
}

function AssignForm({ t, port, taskId, onSend, onClose }: FormProps) {
  const { options, load } = useOptions(port, taskId);
  const [chosen, setChosen] = useState<string | null>(null);
  const form = useFirstPairFocus(options);
  const option = options?.find((one) => pairKey(one) === chosen);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (option === undefined) return;
    onSend({ profile_revision_id: option.profileRevisionId, assignee_node_id: option.nodeId, assignee_host_id: option.hostId });
  };
  return (
    <DialogFrame title={boardT("board.assign.title", { id: taskId })} onClose={onClose}>
      <form ref={form} onSubmit={onSubmit}>
        <Choice t={boardT} options={options} nodes={options?.nodes} chosen={chosen} onChoose={setChosen} onRetry={load} />
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" aria-disabled={option === undefined}>{t("s1.step.assign")}</button>
        </div>
      </form>
    </DialogFrame>
  );
}

export function StepForm({ kind, ...props }: FormProps & { readonly kind: FormStep }) {
  return kind === "criterion" ? <CriterionForm {...props} /> : <AssignForm {...props} />;
}
