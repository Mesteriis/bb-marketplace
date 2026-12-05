import { useRef, useState } from "react";
import type { RulePreview } from "../../core/irpf/contract.ts";
import type { LowValueRuleInput } from "../../core/irpf/low-value.ts";
import type { FindingView } from "../../core/radar/contract.ts";
import { actionLabels, legalText, type RadarAction } from "../../core/radar/status.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { RuleForm } from "../irpf/rules.tsx";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { consolidatedText } from "../../core/radar/sources.ts";
import { effectText, endDay, finalDraft, momentText, roleText, ruleDraft, topicLabels } from "./model.ts";

/** The temporary version a final one replaces: the active provisional one with the highest priority. */
const temporaryOf = (view: FindingView) => view.versions.filter(row => row.state === "active" && row.role === "provisional")
  .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0] ?? { unitLimitMinor: null, annualCapMinor: null, priority: null };
import "../irpf/irpf.css";

export type Decision = "acknowledge" | "dismiss" | "snooze" | "needs_code_change";
export type EndPreview = { ok: boolean; reason: string | null; text: string; confirmation: string };
export interface FindingActions {
  decide(id: string, decision: Decision, until: string | null): Promise<void>;
  /** Resolves with the preview and its confirmation: saving needs both to match what is shown. */
  previewRule(id: string, rule: LowValueRuleInput): Promise<RulePreview & { confirmation: string }>;
  saveRule(id: string, rule: LowValueRuleInput, confirmation: string): Promise<void>;
  previewEnd(id: string, until: string): Promise<EndPreview>;
  endRule(id: string, until: string, confirmation: string): Promise<void>;
}

const decisionText: Record<string, string> = { accepted: "принято к сведению", dismissed: "отклонено", snoozed: "отложено",
  rule_created: "создана версия правила", needs_code_change: "нужна правка расчёта" };
const ruleForms = new Set<RadarAction>(["create_rule_version", "finalize_rule_version", "assess_impact"]);
const opening = new Set<RadarAction>([...ruleForms, "end_rule_version", "snooze"]);

/** One change of the law: what it is, where it stands legally, what it touches, the sources and the verifier's word,
 * and only the actions its status allows. */
export function FindingCard({ view, catalog, actions }: { view: FindingView; catalog: ReadonlyMap<string, string>; actions: FindingActions }) {
  const { finding } = view;
  const [open, setOpen] = useState<RadarAction | null>(null);
  const [until, setUntil] = useState<string>();
  const action = useAction();
  const confirmation = useRef("");
  const verdictOf = (url: string) => view.verdicts.flatMap(row => row.verdict?.sources.filter(source => source.url === url) ?? []).at(-1);
  const last = finding.decisions.at(-1);
  const run = (decision: Decision, day: string | null = null) => void action.run(async () => {
    await actions.decide(finding.id, decision, day);
    setOpen(null);
  });
  return <article className="ledger-radar-finding" aria-label={finding.title}>
    <header className="ledger-radar-head">
      <h3>{finding.title}</h3>
      <p className="ledger-radar-muted">{view.mode} · {legalText(finding.legal)} · {topicLabels[finding.topic]}</p>
    </header>
    <p className="ledger-radar-summary">{finding.summary}</p>
    <dl className="ledger-radar-lines">
      <div><dt>Действие</dt><dd>{effectText(finding.effect)}</dd></div>
      <div><dt>Влияние</dt><dd>{finding.impact.text}{view.moneyShown && finding.impact.minor !== null
        ? <> · <span className="ledger-radar-amount">{amount(finding.impact.minor, "EUR")}</span></> : null}</dd></div>
      <div><dt>Правила Ledger</dt><dd>{finding.impact.rules.length ? finding.impact.rules.map(id => catalog.get(id) ?? id).join("; ") : "—"}</dd></div>
      {view.versions.length > 0 && <div><dt>Версии правила</dt><dd>{view.versions.map(row => `${roleText[row.role]}${row.state === "ended"
        ? `, окончена по ${formatDay(row.until ?? "")}` : row.state === "removed" ? ", убрана владельцем" : ""} · ${momentText(row.at)}`).join("; ")}</dd></div>}
      {view.state !== "verified" && last && <div><dt>Решение</dt><dd>{decisionText[last.state]}{last.until ? ` до ${formatDay(last.until)}` : ""}
        {" "}· {momentText(last.at)}</dd></div>}
    </dl>
    <Disclosure label={`Юридический статус: ${finding.legal.history.length} ${finding.legal.history.length === 1 ? "запись" : "записи"}`}>
      <ol className="ledger-radar-list">
        {finding.legal.history.map(row => <li key={`${row.status}-${row.at}`}>{formatDay(row.since)} — {legalText(row)}</li>)}
      </ol>
    </Disclosure>
    <Disclosure label={`Источники и проверка: ${finding.sources.length}`}>
      <ul className="ledger-radar-sources">
        {finding.sources.map(source => {
          const verdict = verdictOf(source.url);
          return <li key={source.url}>
            <a href={source.url} target="_blank" rel="noreferrer noopener">{source.authority} · {source.publicationId}</a>
            {consolidatedText(source.url) && <span className="ledger-radar-muted"> · консолидированный текст: что меняется</span>}
            <span className="ledger-radar-muted"> · {formatDay(source.publishedOn)}</span>
            <blockquote>{source.quote}</blockquote>
            <p className="ledger-radar-muted">{verdict ? `Проверяющий: ${verdict.opened ? "открыл" : "не открыл"}, ${verdict.confirms
              ? "подтверждает" : "не подтверждает"}${verdict.note ? ` — ${verdict.note}` : ""}` : "Проверяющий подтвердил по другому источнику."}</p>
          </li>;
        })}
      </ul>
    </Disclosure>
    <Notice label="Не применяется автоматически">Не применяется автоматически: расчёты меняются только версией правила, которую
      утверждаете вы; закрытые периоды не меняются.</Notice>
    <div className="ledger-radar-actions">
      {view.actions.map(id => <Button key={id}
        rank={id === "create_rule_version" || id === "end_rule_version" || id === "finalize_rule_version" ? "primary" : "secondary"}
        aria-expanded={opening.has(id) ? open === id : undefined} disabled={action.busy}
        onClick={() => {
          if (opening.has(id)) setOpen(current => current === id ? null : id);
          else run(id as Decision);
        }}>{actionLabels[id]}</Button>)}
    </div>
    {open === "snooze" && <div className="ledger-radar-snooze">
      <Field label="Отложить до">{control => <DateField {...control} onChange={setUntil} />}</Field>
      <Button disabled={action.busy || !until} onClick={() => run("snooze", until ?? null)}>Отложить</Button>
    </div>}
    {open && ruleForms.has(open) && <div className="ledger-irpf"><RuleForm key={open}
      start={open === "finalize_rule_version" ? finalDraft(finding, temporaryOf(view)) : ruleDraft(finding)} previewOnly={open === "assess_impact"}
      label={open === "assess_impact" ? `Влияние: ${finding.title}` : open === "finalize_rule_version"
        ? `Окончательная версия порога: ${finding.title}` : `Версия порога из находки: ${finding.title}`}
      previewRule={async rule => {
        const preview = await actions.previewRule(finding.id, rule);
        confirmation.current = preview.confirmation;
        return preview;
      }}
      saveRule={rule => actions.saveRule(finding.id, rule, confirmation.current)} done={() => setOpen(null)} /></div>}
    {open === "end_rule_version" && <EndForm finding={view.finding} actions={actions} done={() => setOpen(null)} />}
    {action.feedback}
  </article>;
}

/** The end of the finding's versions after a repeal: their last day, the preview of what changes, then the owner's word. */
function EndForm({ finding, actions, done }: { finding: FindingView["finding"]; actions: FindingActions; done(): void }) {
  const action = useAction();
  const [until, setUntil] = useState<string | undefined>(endDay(finding));
  const [preview, setPreview] = useState<EndPreview>();
  return <form className="ledger-radar-block" aria-label={`Окончание версии: ${finding.title}`} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (!until) throw new Error("Укажите последний день версии.");
      if (!preview) {
        setPreview(await actions.previewEnd(finding.id, until));
        return;
      }
      await actions.endRule(finding.id, until, preview.confirmation);
      done();
    });
  }}>
    <Field label="Последний день версии" hint="После него версия не действует; закрытые периоды не меняются">{control =>
      <DateField {...control} defaultValue={endDay(finding)} onChange={value => { setUntil(value); setPreview(undefined); }} />}</Field>
    {preview && <Notice tone={preview.ok ? "info" : "warning"} label="Что изменит окончание">{preview.text}</Notice>}
    <div className="ledger-radar-actions">
      <Button rank={preview?.ok ? "primary" : "secondary"} type="submit" disabled={action.busy || (preview !== undefined && !preview.ok)}>
        {preview?.ok ? "Окончить версию" : "Показать эффект"}</Button>
    </div>
    {action.feedback}
  </form>;
}
