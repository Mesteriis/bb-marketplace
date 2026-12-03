import type { ReactNode } from "react";
import "./steps.css";

export type StepState = "done" | "active" | "waiting" | "blocked";

export interface StepItem {
  id: string;
  label: string;
  state: StepState;
  /** One line on what the step shows now. */
  detail?: ReactNode;
  /** The step's one action, usually a button. */
  action?: ReactNode;
}

const marks: Record<StepState, string> = { done: "Выполнено", active: "Текущий шаг", waiting: "Ещё не начат", blocked: "Есть препятствие" };

/** A guided path top to bottom: each step has a state and at most one action. */
export function Steps({ label, steps }: { label: string; steps: readonly StepItem[] }) {
  return <ol className="ledger-steps" aria-label={label}>
    {steps.map((step, index) => <li key={step.id} className="ledger-step" data-state={step.state}
      aria-current={step.state === "active" ? "step" : undefined}>
      <span className="ledger-step-mark" aria-hidden="true">{step.state === "done" ? "✓" : index + 1}</span>
      <div className="ledger-step-body">
        <span className="ledger-step-label">{step.label}<span className="ledger-step-state"> · {marks[step.state]}</span></span>
        {step.detail && <span className="ledger-step-detail">{step.detail}</span>}
      </div>
      {step.action && <div className="ledger-step-action">{step.action}</div>}
    </li>)}
  </ol>;
}
