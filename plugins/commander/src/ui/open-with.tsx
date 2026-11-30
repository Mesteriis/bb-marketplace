import { useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BUILTIN_VIEWER } from "../core/preview.ts";
import type { ViewerOpened } from "../core/wire/rpc.ts";
import { bytes } from "./model.ts";
import { ru } from "./strings.ts";

export function OpenWith({ name, size, choices, current, open, close }: {
  name: string; size: string; choices: ViewerOpened["choices"]; current: string;
  open: (key: string) => void; close: () => void;
}) {
  const [selected, setSelected] = useState(() => current === BUILTIN_VIEWER || choices.some(({ key }) => key === current)
    ? current : choices[0]?.key ?? BUILTIN_VIEWER);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const items = [...choices.map(({ key, title, extensionId, priority }) =>
    ({ key, title, detail: `${extensionId} · ${ru.extensionViewer.priority} ${priority}` })),
  { key: BUILTIN_VIEWER, title: ru.extensionViewer.builtin, detail: ru.extensionViewer.builtinDetail }];
  return <Dialog open onOpenChange={(value) => { if (!value) close(); }}>
    <DialogContent className="cm-ext-chooser" hideCloseButton
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        const index = items.findIndex(({ key }) => key === selected);
        buttons.current[Math.max(0, index)]?.focus();
      }}>
      <header className="cm-ext-chooser-title">
        <Icon name="Folder" className="size-4" aria-hidden="true" />
        <div><DialogTitle>{ru.extensionViewer.openWith}</DialogTitle><DialogDescription>{name} · {bytes(size)}</DialogDescription></div>
      </header>
      <div className="cm-ext-choices" role="group" aria-label={ru.extensionViewer.openWith} onKeyDown={(event) => {
        const index = buttons.current.indexOf(event.target as HTMLButtonElement);
        const offset = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!offset || index < 0) return;
        event.preventDefault();
        buttons.current[(index + offset + items.length) % items.length]?.focus();
      }}>
        {items.map(({ key, title, detail }, index) => <button key={key} ref={(button) => { buttons.current[index] = button; }}
          type="button" aria-pressed={selected === key} onClick={() => setSelected(key)}>
          <Icon name={key === BUILTIN_VIEWER ? "Eye" : "ListTodo"} className="size-4" aria-hidden="true" />
          <div><strong>{title}</strong><span>{detail}</span></div>
        </button>)}
      </div>
      <div className="cm-actions">
        <Button variant="outline" size="sm" onClick={close}>{ru.cancel}</Button>
        <Button size="sm" onClick={() => open(selected)}>{ru.extensionViewer.open}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
