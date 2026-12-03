import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { formatDay, maskDay, parseDay } from "./dates.ts";
import "./date-field.css";

type DateFieldProps = {
  /** Pass instead of wrapping the field in a `<label>`, so the error text stays out of the label. */
  label?: string;
  id?: string;
  /** Submitted as an ISO day through a hidden input, exactly as `<input type="date">` did. */
  name?: string;
  defaultValue?: string;
  /** Read-only display of a fixed day. */
  value?: string;
  required?: boolean;
  readOnly?: boolean;
  min?: string;
  max?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onChange?(day: string | undefined): void;
};

function problem(day: string | undefined, text: string, min?: string, max?: string) {
  if (!text) return "";
  if (!day) return "Введите дату в формате дд.мм.гггг.";
  if (min && day < min) return `Дата не раньше ${formatDay(min)}.`;
  if (max && day > max) return `Дата не позже ${formatDay(max)}.`;
  return "";
}

/**
 * Text day field with a `дд.мм.гггг` mask; a pasted ISO day is accepted too. A wrong day is marked with
 * `aria-invalid` and explained under the field once the owner leaves it or submits the form.
 */
export function DateField({ label, name, defaultValue, value, min, max, onChange, ...input }: DateFieldProps) {
  const hidden = useRef<HTMLInputElement>(null);
  const visible = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const ownId = useId();
  const id = input.id ?? ownId;
  const [error, setError] = useState("");
  // React rewrites `defaultValue` on every render, and for a hidden input that is its current value, so the ISO
  // day is written here and after a form reset instead of through props.
  useLayoutEffect(() => {
    const field = visible.current;
    if (!field || !hidden.current) return;
    hidden.current.value = parseDay(field.value) ?? "";
    const form = field.form;
    const restore = () => setTimeout(() => {
      if (hidden.current) hidden.current.value = parseDay(field.value) ?? "";
      setError("");
    });
    form?.addEventListener("reset", restore);
    return () => form?.removeEventListener("reset", restore);
  }, [value]);
  function sync(field: HTMLInputElement) {
    const day = parseDay(field.value);
    if (hidden.current) hidden.current.value = day ?? "";
    const message = problem(day, field.value, min, max);
    field.setCustomValidity(message);
    if (!message) setError("");
    onChange?.(day);
    return message;
  }
  const controlled = value !== undefined;
  const described = [input["aria-describedby"], error ? errorId : ""].filter(Boolean).join(" ") || undefined;
  const control = <span className="ledger-date-field">
    <input {...input} id={id} ref={visible} type="text" inputMode="numeric" autoComplete="off" placeholder="дд.мм.гггг" maxLength={10}
      aria-invalid={error ? true : input["aria-invalid"]} aria-describedby={described}
      {...controlled ? { value: formatDay(value), readOnly: true } : { defaultValue: defaultValue ? formatDay(defaultValue) : undefined }}
      onInput={(event: FormEvent<HTMLInputElement>) => {
        const field = event.currentTarget;
        const masked = maskDay(field.value);
        if (masked !== field.value) field.value = masked;
        sync(field);
      }}
      onInvalid={event => setError(event.currentTarget.validationMessage || "Заполните дату.")}
      onBlur={event => {
        const field = event.currentTarget;
        const day = parseDay(field.value);
        if (day && !input.readOnly && !controlled) field.value = formatDay(day);
        setError(sync(field));
      }} />
    {error && <small id={errorId} className="ledger-date-error">{error}</small>}
    {name && <input ref={hidden} type="hidden" name={name} />}
  </span>;
  return label ? <div className="ledger-date-labeled"><label htmlFor={id}>{label}</label>{control}</div> : control;
}
