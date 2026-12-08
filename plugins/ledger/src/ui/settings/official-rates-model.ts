// «Официальные курсы» in the settings (rates history slice): one row per source and currency — the ECB's official reference
// rate by the data's currencies, the Bank of Russia's official euro rate — the span loaded, the days with a rate, the latest
// run in Ledger's day and time (Madrid), what is left and the last error.
import type { CbrHistoryRatesView } from "../../core/russia-tax/contract.ts";
import type { EcbRatesView } from "../../core/spain-tax/contract.ts";

type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type OfficialRateRow = { id: string; source: string; currency: string; span: string; days: string; run: string; problem: string };
type Run = { trigger: "auto" | "button"; startedAt: string; received: number; left: number; error: string | null } | null;

const day = (date: string) => date.split("-").reverse().join(".");
const madrid = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const span = (from: string | null, through: string | null) => from && through ? `${day(from)} – ${day(through)}` : "ещё не загружено";

function runText(run: Run, loadedToday: boolean) {
  if (!run) return "запусков ещё не было";
  return `${madrid.format(new Date(run.startedAt)).replace(",", "")}, ${run.trigger === "auto" ? "автоматически" : "по кнопке"}: получено ${run.received}`
    + ` — ${loadedToday ? "сегодня загружено" : "сегодня ещё не загружено"}`;
}
type Gap = { from: string; until: string };
const gapText = (gaps: readonly Gap[]) => gaps.map(gap => `Разрыв ${day(gap.from)}–${day(gap.until)}: курсов нет, запросится снова.`);
function problemText(run: Run, gaps: readonly Gap[]) {
  const said = run && (run.left || run.error) ? [run.left ? `Осталось ${run.left} дн.` : "", run.error ?? ""] : [];
  return [...said, ...gapText(gaps)].filter(Boolean).join(" ");
}
function unread(id: string, source: string, data: Data<unknown>): OfficialRateRow[] | null {
  if (data.status === "ready") return null;
  return [{ id: `${id}:${data.status}`, source, currency: "—", span: "—", days: "—", run: "—",
    problem: data.status === "loading" ? "Загрузка состояния…" : `Состояние не прочитано: ${data.message}` }];
}

export function officialRatesRows(ecb: Data<EcbRatesView>, cbr: Data<CbrHistoryRatesView>): OfficialRateRow[] {
  const ecbRows = unread("ecb", "ЕЦБ", ecb) ?? (ecb.status === "ready" ? ecb.value.currencies.map(row => ({ id: `ecb:${row.currency}`, source: "ЕЦБ",
    currency: row.currency, span: span(row.from, row.through), days: String(row.days), run: runText(ecb.value.last, ecb.value.loadedToday),
    // Each currency says its own error (review 1, finding 3) and the gaps of its history.
    problem: [row.error ?? "", row.unpublished ? "ЕЦБ не публикует официальный курс этой валюты: проверяется раз в сутки." : "", ...gapText(row.gaps)]
      .filter(Boolean).join(" ") })) : []);
  const cbrRows = unread("cbr", "ЦБ РФ", cbr) ?? (cbr.status === "ready" ? [{ id: "cbr:EUR", source: "ЦБ РФ", currency: "EUR",
    span: span(cbr.value.from, cbr.value.through), days: String(cbr.value.days), run: runText(cbr.value.run, cbr.value.loadedToday),
    problem: problemText(cbr.value.run, cbr.value.gaps) }] : []);
  return [...ecbRows, ...cbrRows];
}
