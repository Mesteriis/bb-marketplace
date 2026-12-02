import { useId, type ReactElement, type ReactNode } from "react";
import "./field.css";

/**
 * Label, control, hint and error in one block. The control receives `id`, `aria-describedby` and
 * `aria-invalid` through the render function so any input, select or custom field fits.
 */
export function Field({ label, hint, error, wide, children }: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  wide?: boolean;
  children(control: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }): ReactElement;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return <div className={wide ? "ledger-field ledger-field-wide" : "ledger-field"}>
    <label className="ledger-field-label" htmlFor={id}>{label}</label>
    {children({ id, "aria-describedby": described, "aria-invalid": error ? true : undefined })}
    {hint && <small id={`${id}-hint`} className="ledger-field-hint">{hint}</small>}
    {error && <p id={`${id}-error`} className="ledger-field-error" role="alert">{error}</p>}
  </div>;
}

/** Fields in columns that collapse to one on a narrow pane; `wide` fields take the whole row. */
export function FieldGrid({ children }: { children: ReactNode }) {
  return <div className="ledger-field-grid">{children}</div>;
}
