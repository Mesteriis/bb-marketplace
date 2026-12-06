import { useState } from "react";
import type { RadarSettings } from "../../core/radar/contract.ts";
import { builtinDomains, domainPreview, maxOwnerDomains, readOwnerDomain } from "../../core/radar/sources.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field } from "../kit/field.tsx";

/** «Разрешённые источники»: the built-in domains with their reasons (kept), the owner's own (added and removed at once,
 * checked as a bare domain name) and the addresses a domain lets in. */
export function DomainsBlock({ settings, save }: { settings: RadarSettings;
  save(settings: RadarSettings): Promise<unknown> }) {
  const action = useAction();
  const [text, setText] = useState("");
  const read = text.trim() ? readOwnerDomain(text, settings.domains) : null;
  const store = (domains: string[], done: string) => action.run(async () => {
    await save({ ...settings, domains });
    return done;
  });
  return <section className="ledger-radar-block" aria-label="Разрешённые источники">
    <h2>Разрешённые источники</h2>
    <p className="ledger-radar-muted">Находка без ссылки на один из этих доменов отклоняется; ссылки на другие домены отбрасываются.
      Домен разрешает сам себя и свои поддомены, только https на стандартном порту.</p>
    <h3>Свои домены</h3>
    {settings.domains.length ? <ul className="ledger-radar-domains" aria-label="Свои домены">
      {settings.domains.map(domain => <li key={domain}>
        <span className="ledger-radar-cell"><span>{domain}</span><span className="ledger-radar-muted">{domainPreview(domain).join(" и ")}</span></span>
        <Button disabled={action.busy} aria-label={`Убрать домен ${domain}`}
          onClick={() => void store(settings.domains.filter(item => item !== domain), `Домен ${domain} убран.`)}>Убрать</Button>
      </li>)}
    </ul> : <EmptyState>Своих доменов нет: радар пользуется только встроенными.</EmptyState>}
    <form className="ledger-radar-snooze" aria-label="Добавить домен" onSubmit={event => {
      event.preventDefault();
      if (!read?.ok) return;
      void store([...settings.domains, read.domain], `Домен ${read.domain} добавлен.`).then(() => setText(""));
    }}>
      <Field label="Добавить домен" error={read && !read.ok ? read.error : undefined}>{control =>
        <input {...control} value={text} spellCheck={false} autoCapitalize="none" maxLength={253} onChange={event => setText(event.target.value)} />}</Field>
      <Button type="submit" disabled={action.busy || !read?.ok}>Добавить</Button>
    </form>
    <p className="ledger-radar-muted">Только имя, например gencat.cat: без https://, пути и порта; до {maxOwnerDomains} доменов.</p>
    {read?.ok && <p className="ledger-radar-muted" role="status" aria-label="Будут приниматься">Будут приниматься: {domainPreview(read.domain).join(" и ")}
      {read.domain !== text.trim().toLowerCase() ? ` (сохранится как ${read.domain})` : ""}.</p>}
    {action.feedback}
    <Disclosure label={`Встроенные домены: ${builtinDomains.length}`}>
      <DataTable label="Встроенные домены" columns={[{ key: "domain", label: "Домен" }, { key: "reason", label: "Зачем" }]}
        groups={[{ id: "builtin", rows: builtinDomains.map(row => ({ id: row.domain, cells: { domain: row.domain, reason: row.reason } })) }]} />
      <p className="ledger-radar-muted">Встроенные домены — официальные издатели; убрать их нельзя.</p>
    </Disclosure>
  </section>;
}
