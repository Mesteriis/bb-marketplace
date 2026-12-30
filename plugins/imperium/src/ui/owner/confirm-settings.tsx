import { useEffect, useRef, useState, type FormEvent } from "react";
import { boardT as b } from "../board/card.tsx";
import { t } from "../i18n/translator.ts";
import type { ConfirmChange, ConfirmChanged, OwnerConfirmMode, OwnerConfirmPort, OwnerConfirmState, OwnerSessionPort, PresenceReason } from "../ports.ts";
import { tooShort } from "./phrase.ts";
import { PhraseField } from "./phrase-field.tsx";
import { serverDeadline } from "./server-deadline.ts";
import { Countdown } from "./countdown.tsx";
import { SETTINGS_STYLE } from "./settings-style.ts";

const modes = ["none", "phrase", "touchid"] as const;
const icon = {
  none: "M4 12l5 5L20 6",
  phrase: "M4 5h16v14H4z M8 12h.2 M12 12h.2 M16 12h.2",
  touchid: "M4 6q8-8 16 0M3 13a9 9 0 0 1 18 0v3M5 18q1-2 1-5a6 6 0 0 1 12 0q0 4 2 6M8 21q1-3 1-8a3 3 0 0 1 6 0q0 5 2 8M12 13q0 6-1 9",
  title: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 12l3 3 5-6",
};
function Mark({ name }: { name: keyof typeof icon }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon[name]} /></svg>;
}
const presence = (reason: PresenceReason) => t(`owner.presence.${reason}`);
function problem(answer: Extract<ConfirmChanged, {ok:false}>) {
  switch (answer.code) {
    case "bad_signature": return t("owner.phrase.wrong");
    case "owner_locked": return t("owner.reason.owner_locked");
    case "phrase_too_short": return b("board.confirm.minimum");
    case "presence_unavailable": return presence(answer.reason ?? "failed");
    case "confirmation_required": return b("board.confirm.changed");
    case "confirmation_declined": return b("board.confirm.declined");
    case "presence_failed": return b("board.confirm.macFailed");
    case "confirmation_busy": return t("owner.busy", { asking: answer.asking ?? b("board.confirm.title") });
    case "unreachable": return b("board.confirm.offline");
    default: return b("board.confirm.rejected");
  }
}

export function ConfirmSettings({ port, session, group }: { group?: string; port: OwnerConfirmPort; session?: OwnerSessionPort }) {
  const [state, setState] = useState<OwnerConfirmState>();
  const [selected, select] = useState<OwnerConfirmMode>("none");
  const [edit, setEdit] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [saved, setSaved] = useState(false);
  const [until, lock] = useState<number>();
  const version = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const choose = (mode: OwnerConfirmMode, change = false, reset = false) => {
    form.current?.querySelectorAll("input[name=current], input[name=phrase]").forEach(input => { (input as HTMLInputElement).value = ""; });
    select(mode); setEdit(change); setForgot(reset); fail(""); setSaved(false);
  };
  const read = async (expected?: OwnerConfirmMode) => {
    const mine = ++version.current;
    setState(undefined); fail("");
    try {
      const current = await port.read();
      if (mine !== version.current) return;
      setState(current); choose(current.mode);
      if (expected !== undefined) {
        if (expected === current.mode) setSaved(true);
        else fail(b("board.confirm.changed"));
      }
    } catch { if (mine === version.current) fail(b("board.confirm.failed")); }
  };
  useEffect(() => { void read(); return () => { version.current++; }; }, [port]);
  const dirty = state && (edit || selected !== state.mode);
  const system = forgot || state?.mode === "touchid";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !state || !dirty || until !== undefined || (system && !state.system.available)) return;
    const field = (name: string) => event.currentTarget.elements.namedItem(name) as HTMLInputElement | null;
    const current = field("current");
    const phrase = field("phrase");
    if (phrase && tooShort(phrase.value)) { fail(b("board.confirm.minimum")); phrase.focus(); return; }
    const change: ConfirmChange = { mode: selected, ...(phrase && { phrase: phrase.value }), ...(current && { current: current.value }), ...(forgot && { forgot: true }) };
    if (current) current.value = "";
    if (phrase) phrase.value = "";
    const mine = version.current;
    setBusy(true); fail("");
    const answer = await port.set(change);
    if (answer.ok) {
      // A replayed success can name an older mode. Refresh even if the user left the tab.
      if (mine === version.current) await read(answer.mode);
      else await port.read().catch(() => undefined);
    } else if (mine === version.current) {
      if (answer.code === "owner_locked" && answer.lockedUntil && session) lock(await serverDeadline(session, answer.lockedUntil));
      fail(problem(answer));
    }
    setBusy(false);
  };
  const unavailable = state && !state.system.available ? presence(state.system.reason) : null;
  const title = b("board.confirm.title");
  const panel = <section data-part="confirmation" aria-label={title}>
    <style>{SETTINGS_STYLE}</style>
    <div data-part="confirm-title"><Mark name="title" /><h3>{title}</h3>
      {state && <span>{b("board.confirm.current", { mode: b(`board.confirm.${state.mode}`) })}</span>}
    </div>
    {!state ? error ? <p role="alert">{error} <button type="button" onClick={() => void read()}>{b("board.confirm.retry")}</button></p> : <p role="status">{t("common.loading")}</p> :
    <form ref={form} onSubmit={submit}>
      <p>{b("board.confirm.desc")}</p>
      <fieldset disabled={busy} aria-label={title}>
        {modes.map(mode => <label key={mode}>
          <Mark name={mode} />
          <span><b>{b(`board.confirm.${mode}`)}</b>
            <small>{mode === "touchid" && unavailable ? unavailable : b(`board.confirm.${mode}Hint`)}</small>
          </span>
          <input type="radio" name="mode" value={mode} checked={mode === selected} disabled={mode === "touchid" && !!unavailable} onChange={() => choose(mode)} />
        </label>)}
      </fieldset>
      {dirty && !busy && <div data-part="change" key={selected + String(forgot)}>
        {state.mode === "phrase" && !forgot && <PhraseField name="current" label={b("board.confirm.previous")} />}
        {selected === "phrase" && <><PhraseField name="phrase" label={b("board.confirm.next")} reveal /><small>{b("board.confirm.minimum")}</small></>}
        {state.mode === "phrase" && <>
          {!forgot && <button type="button" disabled={!!unavailable} onClick={() => choose("phrase", true, true)}>{b("board.confirm.forgot")}</button>}
          <small>{unavailable ?? b("board.confirm.reset")}</small>
        </>}
        {state.mode === "touchid" && <p>{unavailable ?? b("board.confirm.location")}</p>}
      </div>}
      <small>{b("board.confirm.limits")}</small>
      {busy && <p role="status">{b(system ? "board.confirm.wait" : "board.confirm.saving")}</p>}
      {saved && <p role="status">{b("board.confirm.saved")}</p>}
      {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => void read()}>{b("board.confirm.read")}</button></p>}
      {until !== undefined && <Countdown until={until} done={() => { lock(undefined); fail(""); }} />}
      {!busy && <div data-part="confirm-buttons">
        {dirty ? <>
          <button type="button" onClick={() => choose(state.mode)}>{t("common.cancel")}</button>
          <button type="submit" disabled={until !== undefined || (system && !!unavailable)}>{b(selected === "phrase" ? "board.confirm.save" : selected === "none" ? "board.confirm.disable" : "board.confirm.enable")}</button>
        </> : state.mode === "phrase" && <button type="button" onClick={() => choose("phrase", true)}>{b("board.confirm.edit")}</button>}
      </div>}
    </form>}
  </section>;
  if (!group) return panel;
  return <details name={group} open onToggle={(event) => {
    if (!event.currentTarget.open && dirty && !busy && state) choose(state.mode);
  }}>
    <summary>{title}{state && <span style={{ float: "right" }}>{b(`board.confirm.${state.mode}`)}</span>}</summary>
    {panel}
  </details>;
}
