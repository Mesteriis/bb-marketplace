import { useId, useRef, useState } from "react";
import { PassportCommand } from "../../core/domain/project-passport.ts";
import { RULE_LIMIT, ruleText, type ActiveRule, type RuleEdit, type RuleOffer } from "../../core/domain/project-rule.ts";
import type { ProjectRulesPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import type { ProjectsTranslator } from "./server-badge.tsx";

type Controls = { readonly t: ProjectsTranslator; readonly tabIndex: number };
type Save = (edit: RuleEdit) => void;

function Proposal({ offer, t, tabIndex, editable, busy, full, save }: Controls & {
  offer: RuleOffer; editable: boolean; busy: boolean; full: boolean; save: Save;
}) {
  const subject = { id: offer.id, hash: offer.hash };
  return <article data-part="rule-offer">
    <strong>{t("projects.rules.offer")}</strong>
    <p>{offer.text}</p>
    {offer.command && <code>{offer.command}</code>}
    <ol>{offer.examples.map(example => <li key={example.runId}>
      <code>{example.place}</code>
      <span>{example.problem} · {example.need}</span>
    </li>)}</ol>
    {editable && <div data-part="rule-actions">
      <button type="button" tabIndex={tabIndex} disabled={busy || full} onClick={() => save({ action: "accept", ...subject })}>{t("projects.rules.accept")}</button>
      <button type="button" tabIndex={tabIndex} disabled={busy} onClick={() => save({ action: "dismiss", ...subject })}>{t("projects.rules.dismiss")}</button>
    </div>}
  </article>;
}

function RuleEditor({ t, tabIndex, row, busy, save, cancel }: Controls & {
  row: ActiveRule | null; busy: boolean; save: Save; cancel(): void;
}) {
  const [text, setText] = useState(row?.text ?? "");
  const [command, setCommand] = useState(row?.command ?? "");
  const id = useId();
  const validText = ruleText.safeParse(text).data;
  const validCommand = PassportCommand.safeParse(command).data;
  const ready = validText !== undefined && (command.trim() === "" || validCommand !== undefined);
  const submit = () => {
    if (busy || !ready || validText === undefined) return;
    const fields = { text: validText, ...(validCommand ? { command: validCommand } : {}) };
    if (row) save({ action: "edit", id: row.id, rev: row.rev, ...fields });
    else save({ action: "add", ...fields });
  };
  return <form data-part="rule-editor" onSubmit={event => { event.preventDefault(); submit(); }}>
    <dl>
      <dt><label htmlFor={id}>{t("projects.rules.text")}</label></dt>
      <dd><input id={id} autoFocus name="rule-text" tabIndex={tabIndex} value={text} required maxLength={140} disabled={busy}
        onChange={event => setText(event.currentTarget.value)}/></dd>
      <dt><label htmlFor={id + "-command"}>{t("projects.rules.command")}</label></dt>
      <dd><input id={id + "-command"} name="rule-command" tabIndex={tabIndex} value={command} maxLength={1000} disabled={busy}
        onChange={event => setCommand(event.currentTarget.value)}/></dd>
    </dl>
    <div data-part="rule-actions">
      <button type="submit" tabIndex={tabIndex} disabled={busy || !ready}>{t("common.save")}</button>
      <button type="button" tabIndex={tabIndex} disabled={busy} onClick={cancel}>{t("common.cancel")}</button>
    </div>
  </form>;
}

export function RuleDetails({ t, tabIndex, port, store, projectId }: Controls & { port: ProjectRulesPort; store: UiStore; projectId: string }) {
  const revision = useUiValue(store, state => state.revision);
  const { data, failed, load } = useRead(() => port.read(projectId), String(revision), projectId);
  const [editor, edit] = useState<ActiveRule | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"saveFailed" | "changed" | "limit">();
  const title = useRef<HTMLElement>(null);

  function closeEditor() {
    title.current?.focus();
    edit(undefined);
  }
  async function submit(change: RuleEdit) {
    setBusy(true);
    setError(undefined);
    try {
      await port.save(projectId, change);
      closeEditor();
      load();
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : "";
      if (code === "stale_offer" || code === "stale_revision") {
        setError("changed");
        closeEditor();
        load();
      } else setError(code === "rule_limit" ? "limit" : "saveFailed");
    } finally { setBusy(false); }
  }

  const save: Save = change => void submit(change);
  const full = (data?.rules.length ?? 0) >= RULE_LIMIT;
  return <section data-part="project-rules" aria-label={t("projects.rules.title")}>
    <strong ref={title} tabIndex={-1}>{t("projects.rules.title")}</strong>
    {failed && <div data-part="rule-actions">
      <span role="alert">{t("projects.rules.readFailed")}</span>
      <button type="button" tabIndex={tabIndex} onClick={load}>{t("common.retry")}</button>
    </div>}
    {!data && !failed && <span role="status">{t("common.loading")}</span>}
    {error && <span role="alert">{t(`projects.rules.${error}`)}</span>}
    {data?.offers.map(offer => <Proposal key={offer.id} offer={offer} t={t} tabIndex={tabIndex} save={save}
      editable={data.editable && !failed} busy={busy} full={full}/>)}
    {data?.rules.length === 0 && <span data-part="note">{t("projects.rules.empty")}</span>}
    {data && data.rules.length > 0 && <ul data-part="active-rules">{data.rules.map(row => <li key={row.id}>
      <span>{row.text}</span>
      {row.command && <code>{row.command}</code>}
      {data.editable && !failed && <div data-part="rule-actions">
        <button type="button" tabIndex={tabIndex} disabled={busy} aria-label={t("projects.rules.editNamed", { text: row.text })}
          onClick={() => edit(row)}>{t("projects.rules.edit")}</button>
        <button type="button" tabIndex={tabIndex} disabled={busy} aria-label={t("projects.rules.removeNamed", { text: row.text })}
          onClick={() => save({ action: "remove", id: row.id, rev: row.rev })}>{t("projects.rules.remove")}</button>
      </div>}
    </li>)}</ul>}
    {data?.editable && !failed && (editor === undefined
      ? <button type="button" tabIndex={tabIndex} disabled={busy || full} onClick={() => edit(null)}>{t("projects.rules.add")}</button>
      : <RuleEditor key={editor?.id ?? "new"} t={t} tabIndex={tabIndex} row={editor} busy={busy} save={save} cancel={closeEditor}/>)}
    {data?.editable && full && error !== "limit" && <span data-part="note">{t("projects.rules.limit")}</span>}
  </section>;
}
