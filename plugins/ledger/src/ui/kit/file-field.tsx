import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import "./file-field.css";

/**
 * Own «Выбрать файл» button with the chosen name; the real file input stays focusable and labelled.
 * Pass `label` instead of wrapping the field in a `<label>`, so the button text does not join the label.
 */
export function FileField({ label, onChange, ...input }: {
  label?: string;
  id?: string;
  name?: string;
  accept?: string;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onChange?(event: ChangeEvent<HTMLInputElement>): void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const ownId = useId();
  const id = input.id ?? ownId;
  const [chosen, setChosen] = useState("");
  useEffect(() => {
    const form = field.current?.form;
    const clear = () => setChosen("");
    form?.addEventListener("reset", clear);
    return () => form?.removeEventListener("reset", clear);
  }, []);
  const control = <span className="ledger-file-field">
    <input {...input} id={id} ref={field} type="file" className="ledger-file-input" onChange={event => {
      setChosen([...event.currentTarget.files ?? []].map(file => file.name).join(", "));
      onChange?.(event);
    }} />
    {/* Visual twins of the real input, which keeps focus and announces the chosen file itself. */}
    <button type="button" tabIndex={-1} aria-hidden="true" disabled={input.disabled} onClick={() => field.current?.click()}>Выбрать файл</button>
    <span className="ledger-file-name" aria-hidden="true">{chosen || "Файл не выбран"}</span>
  </span>;
  return label ? <div className="ledger-file-labeled"><label htmlFor={id}>{label}</label>{control}</div> : control;
}
