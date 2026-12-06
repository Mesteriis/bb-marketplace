import { useEffect, useState } from "react";
import type { GitResult } from "../../core/git.ts";
import type { MessageKey } from "../../core/i18n/dictionary.ts";
import { confirmationLines, formatCommand, parseCommandLine, setupConfig, type SetupConfig, type SetupReport } from "../../core/worktree-setup/model.ts";
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";
import type { SetupApi } from "./setup-api.ts";

/** What the owner will confirm: every file and every command as written, and a check box the first time. */
export function SetupSummary({setup, confirmed, onConfirmed}: {setup: SetupConfig; confirmed: boolean | null; onConfirmed(value: boolean): void}) {
  const t = useT();
  return <div className="git-setup-summary" role="group" aria-label={t("wt.setup-title")}>
    <p>{t("wt.setup-will")}</p>
    <ul className="g-mono">{confirmationLines(setup).map(line => <li key={line}>{line}</li>)}</ul>
    {confirmed !== null && <label><input type="checkbox" checked={confirmed} onChange={event => onConfirmed(event.target.checked)}/> {t("wt.setup-confirm")}</label>}
  </div>;
}

/** The setup of this repository: switch, files, commands (a line each), what a failure does. Saving asks for a new confirmation. */
export function SetupDialog({copyId, api, onClose}: {copyId: string; api: SetupApi; onClose(): void}) {
  const t = useT();
  const [enabled, setEnabled] = useState(false);
  const [files, setFiles] = useState("");
  const [commands, setCommands] = useState("");
  const [stop, setStop] = useState(true);
  const [timeouts, setTimeouts] = useState<(number | undefined)[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    api.get(copyId).then(({setup}) => {
      if (!active) return;
      setEnabled(setup.enabled); setFiles(setup.copy.join("\n")); setCommands(setup.commands.map(item => formatCommand(item.argv)).join("\n"));
      setStop(setup.onFailure === "stop"); setTimeouts(setup.commands.map(item => item.timeoutMs)); setLoaded(true);
    }, cause => { if (active) setMessage(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [api, copyId]);
  const save = async () => {
    const lines = commands.split("\n").map(line => line.trim()).filter(Boolean);
    const parsed = lines.map(parseCommandLine);
    if (parsed.some(argv => argv === null)) { setMessage(t("wt.setup-bad-quote")); return; }
    // A timeout written earlier stays with a command that is still on the same line.
    const candidate = {enabled, copy: files.split("\n").map(line => line.trim()).filter(Boolean),
      commands: parsed.map((argv, index) => ({argv: argv!, ...(timeouts[index] ? {timeoutMs: timeouts[index]} : {})})), onFailure: stop ? "stop" as const : "continue" as const};
    const checked = setupConfig.safeParse(candidate);
    if (!checked.success) { setMessage(t("wt.setup-bad", {code: checked.error.issues[0]?.message ?? "INVALID_INPUT"})); return; }
    setBusy(true);
    try { await api.set(copyId, checked.data); setMessage(t("wt.setup-saved")); }
    catch (cause) { setMessage(t("wt.setup-bad", {code: cause instanceof Error ? cause.message : "INVALID_INPUT"})); }
    finally { setBusy(false); }
  };
  return <Dialog title={t("wt.setup-title")} busy={busy} wide onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={busy || !loaded} onClick={() => void save()}>{t("wt.setup-save")}</button>
  </>}>
    <p className="g-muted">{t("wt.setup-note")}</p>
    <label><input type="checkbox" checked={enabled} disabled={!loaded} onChange={event => setEnabled(event.target.checked)}/> {t("wt.setup-enabled")}</label>
    <label>{t("wt.setup-copy")}<textarea className="g-inp g-mono" rows={3} value={files} disabled={!loaded} onChange={event => setFiles(event.target.value)}/></label>
    <label>{t("wt.setup-commands")}<textarea className="g-inp g-mono" rows={4} value={commands} disabled={!loaded} onChange={event => setCommands(event.target.value)}/></label>
    <label><input type="checkbox" checked={stop} disabled={!loaded} onChange={event => setStop(event.target.checked)}/> {t("wt.setup-stop")}</label>
    {message && <p role="status">{message}</p>}
  </Dialog>;
}

/** How a created worktree's setup ended, for the owner: each file and command with its status, and a command's cleaned output tail. */
export function SetupResult({report, skipped, onClose}: {report: SetupReport | null; skipped: GitResult["setupSkipped"] | null; onClose(): void}) {
  const t = useT();
  const key = (value: string) => ("wt.setup-st." + value) as MessageKey;
  return <Dialog title={t("wt.setup-result")} wide onClose={onClose} actions={<button type="button" className="g-btn pri" onClick={onClose}>{t("common.close")}</button>}>
    <p role="status">{skipped ? t(skipped === "error" ? "wt.setup-skipped-error" : "wt.setup-skipped-not-confirmed") : report?.state === "done" ? t("wt.setup-done") : t("wt.setup-failed")}</p>
    {report && report.copy.length > 0 && <><h4>{t("wt.setup-files")}</h4>
      <ul className="g-mono">{report.copy.map(row => <li key={row.path}>{row.path} — {t(key(row.status))}{row.code ? " (" + row.code + ")" : ""}{row.bytes !== undefined ? " · " + row.bytes + " B" : ""}</li>)}</ul></>}
    {report && report.commands.length > 0 && <><h4>{t("wt.setup-cmds")}</h4>
      <ul className="g-mono">{report.commands.map(row => <li key={row.index}>{row.name} — {t(key(row.status))}{row.exitCode !== null ? " (" + row.exitCode + ")" : ""} · {row.durationMs} ms
        {row.tail && <details><summary>{t("wt.setup-output")}{row.truncated ? " …" : ""}</summary><pre>{row.tail}</pre></details>}</li>)}</ul></>}
  </Dialog>;
}
