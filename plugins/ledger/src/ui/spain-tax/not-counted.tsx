import { notCounted } from "../../core/spain-tax/not-counted.ts";
import { Disclosure } from "../kit/disclosure.tsx";

/** «Чего Ledger не считает»: obligations with no ready declaration here — text and AEAT links only, no figures. */
export function NotCountedBlock() {
  return <section className="ledger-spain-tax-block" aria-label="Чего Ledger не считает">
    <Disclosure label="Чего Ledger не считает — проверить с бухгалтером">
      <p className="ledger-spain-tax-muted">Ledger не готовит эти декларации и книги и не проверяет, обязаны ли вы их подавать. Пороги и сроки —
        по официальным страницам AEAT и со слов бухгалтера.</p>
      <ul className="ledger-spain-tax-list">{notCounted.map(row => <li key={row.models} data-model={row.models}>
        <strong>{row.models}</strong> — {row.text}{" "}
        {row.links.map((link, index) => <span key={link.url}>{index ? ", " : ""}<a href={link.url} target="_blank" rel="noreferrer noopener">{link.label}</a></span>)}
      </li>)}</ul>
    </Disclosure>
  </section>;
}
