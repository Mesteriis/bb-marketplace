import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "./dialogs.tsx";
import type { Problem } from "./model.ts";
import { ProblemLine } from "./pane.tsx";
import { ru } from "./strings.ts";

export type PackFormat = "zip" | "tar";

const extension = /\.(zip|tar)$/i;

/** The name the dialog starts with: one source gives its own name, several give a general one. */
export function packDefaultName(sources: string[], format: PackFormat = "zip"): string {
  const base = sources.length === 1 ? sources[0]!.replace(/\.[^./]+$/, "") || sources[0]! : ru.pack_.defaultName;
  return base + "." + format;
}

/** The format an archive name stands for, or null when it is neither .zip nor .tar. */
export function packFormatOfName(name: string): PackFormat | null {
  const match = extension.exec(name);
  return match && name.length > 4 ? (match[1]!.toLowerCase() as PackFormat) : null;
}

/** «Упаковать»: the archive's name and format, and where it will be saved. */
export function PackDialog({ sources, target, targetCaption, submit, close, busy, error }: {
  sources: string[]; target: string; targetCaption: string;
  submit: (name: string) => void; close: () => void; busy: boolean; error: Problem | null;
}) {
  const [name, setName] = useState(packDefaultName(sources));
  const [invalid, setInvalid] = useState(false);
  const format = packFormatOfName(name) ?? "zip";
  const choose = (next: PackFormat) => setName(extension.test(name) ? name.replace(extension, "." + next) : name + "." + next);
  return <Modal title={ru.pack} close={close} busy={busy}>
    <form className="cm-dialog-form" onSubmit={(event) => {
      event.preventDefault();
      if (packFormatOfName(name) === null) { setInvalid(true); return; }
      setInvalid(false);
      submit(name);
    }}>
      <p className="cm-meta">{ru.pack_.saveIn} <strong>{targetCaption}</strong> · <code>{target}</code></p>
      <label>{ru.pack_.name}<Input className="box-border w-full" value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={255} required autoFocus /></label>
      <div role="radiogroup" aria-label={ru.pack_.format} className="flex items-center gap-4">
        {(["zip", "tar"] as const).map((value) => <label key={value} className="flex items-center gap-2">
          <input type="radio" name="pack-format" checked={format === value} onChange={() => choose(value)} />{value.toUpperCase()}
        </label>)}
      </div>
      {invalid && <p role="alert" className="cm-problem">{ru.pack_.invalidName}</p>}
      {error && <ProblemLine problem={error} />}
      <div className="cm-actions">
        <Button type="submit" size="sm" disabled={busy}>{ru.next}</Button>
        <Button type="button" size="sm" variant="outline" onClick={close}>{ru.cancel}</Button>
      </div>
    </form>
  </Modal>;
}
