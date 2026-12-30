import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { WhileShown } from "../kit/shown.tsx";
import { SCROLL_HINT } from "../kit/scroll-hint.tsx";

const STYLE = SCROLL_HINT + `
dialog[data-part=accept-window] {
  --accept-padding:22px;
  margin:auto; inset:0; width:min(440px,calc(100vw - 24px)); max-height:calc(100vh - 32px); padding:var(--accept-padding);
  border:1px solid var(--border); border-radius:16px; background:var(--background); color:var(--foreground);
  font:14px/1.45 system-ui; overflow-wrap:anywhere; box-shadow:0 12px 48px #0002;
}
dialog[data-part=accept-window]::after { bottom:calc(0px - var(--accept-padding)); }
dialog[data-part=accept-window]::backdrop { background:color-mix(in oklab,var(--background) 54%,transparent); backdrop-filter:blur(6px) }
dialog[data-part=accept-window] h4 {font-size:18px;margin:0 0 16px}
dialog[data-part=accept-window] p {margin:8px 0}
dialog[data-part=accept-window] p:has(bdi){font-weight:600;border-bottom:1px solid var(--border);padding-bottom:12px;margin-bottom:16px}
dialog[data-part=accept-window] [data-part=accept-project]{display:block;color:var(--muted-foreground);font-size:13px;font-weight:400;margin-bottom:3px}
dialog[data-part=accept-window] [role=alert]{color:var(--destructive-text,var(--foreground))}
dialog[data-part=accept-window] [data-part=claim]{white-space:pre-wrap;margin:12px 0}
dialog[data-part=accept-window] [data-part=meta]{color:var(--muted-foreground);font-size:13px}
dialog[data-part=accept-window] summary{cursor:pointer;font-weight:600}
dialog[data-part=accept-window] ul{padding-inline-start:20px}
dialog[data-part=accept-window] label{display:block}
dialog[data-part=accept-window] input{display:block;width:100%;margin-top:7px;min-height:42px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--muted);color:inherit;font:inherit}
dialog[data-part=accept-window] [data-part=actions]{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:18px}
dialog[data-part=accept-window] button{font:inherit;cursor:pointer;border:1px solid var(--border);border-radius:8px;background:var(--muted);color:inherit;padding:7px 13px}
dialog[data-part=accept-window] button[type=submit],dialog[data-part=accept-window] button[data-primary]{background:var(--primary);color:var(--primary-foreground);font-weight:600}
dialog[data-part=accept-window] :focus-visible{outline:2px solid var(--timeline-accent,var(--ring));outline-offset:2px}
@media(prefers-reduced-motion:no-preference){dialog[data-part=accept-window][open]{animation:imperium-rise .16s ease-out}}
`;

export function AcceptTask({ title, project }: { title: string; project: string | undefined }) {
  return <p>{project && <span data-part="accept-project" dir="auto">{project}</span>}<bdi>{title.split("\n", 1)[0]!.trim()}</bdi></p>;
}

interface AcceptWindowProps {
  readonly title: ReactNode;
  readonly children: ReactNode;
  readonly onClose: () => void;
}

export function AcceptWindow(props: AcceptWindowProps) {
  return <WhileShown><OpenWindow {...props} /></WhileShown>;
}

function OpenWindow({ title, children, onClose }: AcceptWindowProps) {
  const box = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const dialog = box.current!;
    dialog.showModal?.();
    dialog.querySelector<HTMLElement>("input, [data-part=cancel]")?.focus({ preventScroll: true });
    dialog.scrollTop = 0;
    return () => dialog.close?.();
  }, []);
  return <dialog ref={box} role="dialog" aria-labelledby={heading} data-part="accept-window"
    onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key === "F6") { e.preventDefault(); e.stopPropagation(); }
    }}>
    <style href="imperium-accept" precedence="medium">{STYLE}</style>
    <h4 id={heading}>{title}</h4>
    {children}
  </dialog>;
}
