import { useEffect, useId, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import type { Problem } from "./model.ts";
import type { Tone } from "./profile-model.ts";

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A dialog drawn by this page's own stylesheet, inside the page's container (the page is a layout container, so it is
 * the containing block of the overlay), so it looks the same in any host and needs no portal. Escape closes it unless
 * `busy`; Tab stays inside; focus goes to the field marked `autoFocus`, else to the dialog.
 */
export function PfModal({ title, subtitle, icon, children, footer, close, busy = false, wide = false, tone }: {
  title: string; subtitle?: ReactNode; icon?: string; children: ReactNode; footer?: ReactNode; close: () => void; busy?: boolean; wide?: boolean; tone?: "bad";
}) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
  }, []);
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) close();
    } else if (event.key === "Tab" && box.current) {
      const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }
  return <>
    <div className="pf-overlay" aria-hidden="true" />
    <div className="pf-modal" ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-wide={wide || undefined} data-tone={tone} onKeyDown={onKeyDown}>
      <header className="pf-modal-head">
        {icon && <Icon name={icon} />}
        <div>
          <h2 id={titleId} className="pf-modal-title">{title}</h2>
          {subtitle && <div className="pf-modal-sub">{subtitle}</div>}
        </div>
      </header>
      <div className="pf-modal-body">{children}</div>
      {footer && <footer className="pf-modal-foot">{footer}</footer>}
    </div>
  </>;
}

export function Btn({ variant = "outline", kbd, icon, children, ...rest }: ComponentProps<"button"> & { variant?: "primary" | "outline" | "danger" | "ghost"; kbd?: string; icon?: string }) {
  return <button type="button" className="pf-btn" data-variant={variant} {...rest}>
    {icon && <Icon name={icon} />}<span>{children}</span>{kbd && <kbd>{kbd}</kbd>}
  </button>;
}

export function Field({ label, hint, error, children, grow }: { label: string; hint?: ReactNode; error?: string; children: (id: string, describedBy: string | undefined) => ReactNode; grow?: boolean }) {
  const id = useId();
  const note = hint || error ? id + "-note" : undefined;
  return <div className="pf-field" data-error={error ? true : undefined} data-grow={grow || undefined}>
    <label htmlFor={id}>{label}</label>
    {children(id, note)}
    {(error || hint) && <p id={note} className="pf-hint" role={error ? "alert" : undefined}>{error ?? hint}</p>}
  </div>;
}

export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly { value: T; label: string; tone?: "bad" }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <div className="pf-seg" role="radiogroup" aria-label={label}
    onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const index = options.findIndex((option) => option.value === value);
      const next = options[(index + (event.key === "ArrowRight" ? 1 : options.length - 1)) % options.length];
      onChange(next.value);
    }}>
    {options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} disabled={disabled}
      tabIndex={option.value === value ? 0 : -1} data-tone={option.tone} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function Tag({ tone, icon, children }: { tone: Tone | "muted"; icon?: string; children: ReactNode }) {
  return <span className="pf-tag" data-tone={tone}>{icon && <Icon name={icon} />}{children}</span>;
}

export function Notice({ tone, icon, title, children }: { tone: "warn" | "bad" | "info" | "ok"; icon: string; title: string; children?: ReactNode }) {
  return <div className="pf-notice" data-tone={tone} role={tone === "bad" ? "alert" : "note"}>
    <Icon name={icon} /><div><strong>{title}</strong>{children && <p>{children}</p>}</div>
  </div>;
}

export function ProblemNotice({ problem }: { problem: Problem }) {
  return <Notice tone="bad" icon="AlertTriangle" title={problem.message}><span className="pf-code">Код: {problem.code}</span></Notice>;
}

/** Sets the window title while the page is shown, and puts the old one back. */
export function usePageTitle(title: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
}
