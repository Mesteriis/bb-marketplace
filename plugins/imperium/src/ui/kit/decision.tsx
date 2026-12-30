import { useLayoutEffect, useRef, type ReactNode } from "react";
import { DialogFrame } from "../board/dialog.tsx";
import { WhileShown } from "./shown.tsx";
import { SCROLL_HINT } from "./scroll-hint.tsx";

const STYLE = SCROLL_HINT + `
dialog[data-part=decision]{margin:auto;padding:0;border:0;border-radius:16px;background:var(--background);color:var(--foreground);width:min(440px,calc(100vw - 32px));max-height:calc(100vh - 32px)}
dialog[data-part=decision]::backdrop{background:rgb(0 0 0 / .38);backdrop-filter:blur(5px)}
dialog[data-part=decision] [data-part=window]{position:static;width:auto;margin:0}
dialog[data-part=decision] [role=dialog]{max-width:none;padding:22px;border-radius:16px;font:14px/1.5 system-ui}
dialog[data-part=decision] h4{font-size:18px;margin-bottom:16px}
dialog[data-part=decision] [data-part=actions]{margin-top:20px}
dialog[data-part=decision] button{border-radius:8px;min-height:37px}
dialog[data-part=decision] button:last-child{background:var(--primary);color:var(--primary-foreground);font-weight:600}
`;

export function Decision({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <WhileShown>
    <VisibleDecision title={title} onClose={onClose}>{children}</VisibleDecision>
  </WhileShown>;
}

function VisibleDecision({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal?.();
    // showModal can scroll to the first button below a long list of permissions.
    node.querySelector('[data-part="window"]')?.scrollIntoView?.({ block: "start" });
    return () => node.close?.();
  }, []);
  return <dialog data-part="decision" ref={ref} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <style>{STYLE}</style>
    <DialogFrame title={title} onClose={onClose}>{children}</DialogFrame>
  </dialog>;
}
