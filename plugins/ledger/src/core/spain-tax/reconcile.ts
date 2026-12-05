// «Сверка с поданным»: Ledger's estimate of each quarter's 303 and 130 against what the AEAT archive says was filed, the
// difference and its likely causes, read from the quarter's own rows. An estimate waiting for the gestoría (PBA).
import type { ReconcileRow, ReconcileView, VatQuarterView } from "./contract.ts";
import { periodFor } from "../tax-forecast/calendar.ts";
import { dayText, euro } from "./text.ts";

/** A filed declaration of the archive: its payments, and the result the owner entered (the archive keeps no sums). */
export type FiledDeclaration = {
  model: "303" | "130"; quarter: number; payments: readonly string[];
  result: { resultMinor: string; pendingMinor: string } | null;
  /** The archive record, for entering its result. */
  declarationId?: string;
};
type Input = {
  year: number; quarters: readonly number[]; vat: readonly VatQuarterView[];
  irpf: readonly { quarter: number; estimateMinor: string | null }[]; filed: readonly FiledDeclaration[];
  /** Today, for a quarter still within its filing window; the start of the activity, for the quarters before it. */
  today?: string; activityFrom?: string | null;
};

const notFiled = "Не подана: в архиве AEAT нет декларации";
const paid = "Платежи декларации в архиве AEAT";

function filedOf(model: "303" | "130", quarter: number, filed: Input["filed"]): { minor: string | null; source: string; id: string | null } {
  const own = filed.filter(row => row.model === model && row.quarter === quarter);
  if (!own.length) return { minor: null, source: notFiled, id: null };
  const id = own[0].declarationId ?? null;
  const entered = own.find(row => row.result);
  if (entered?.result) return { minor: entered.result.resultMinor, source: model === "303" ? "Результат поданной декларации (casilla 71), внесён владельцем"
    : "Результат поданной 130 (графа 19), внесён владельцем", id };
  const payments = own.flatMap(row => row.payments);
  const total = payments.reduce((sum, minor) => sum + BigInt(minor), 0n);
  // A 130 negativa is paid with 0; a 303 a compensar has no payment at all, so its 0 says nothing of the result.
  if (payments.length && (model === "130" || total > 0n)) return { minor: total.toString(), source: paid, id };
  return { minor: null, source: model === "303" ? "Декларация в архиве, результат не внесён: внесите casilla 71"
    : "Декларация в архиве, платёж не внесён", id };
}

function vatReasons(view: VatQuarterView): string[] {
  const rows = view.rows;
  const count = (test: (row: VatQuarterView["rows"][number]) => boolean) => rows.filter(test).length;
  const noVat = rows.filter(row => row.treatment === "no_invoice" && row.kind === "purchase");
  const hinted = count(row => row.basis === "invoice_hint");
  const bySupplier = count(row => row.basis === "supplier");
  const charged = count(row => row.treatment === "eu_charged");
  const foreign = count(row => row.treatment === "foreign_currency");
  const missing = count(row => row.treatment === "missing_vat");
  const clients = count(row => row.treatment === "unknown_client");
  const parts: [number, string][] = [
    [view.unclassified, `Не классифицированы поставщики: ${view.unclassified}.`],
    [hinted, `Режим IVA счёта не подтверждён: ${hinted} — считается по подсказке.`],
    [bySupplier, `Без счёта, по классификации поставщика: ${bySupplier} — IVA поставщика по счёту может отличаться.`],
    [noVat.length, `Испанские расходы без выделенного IVA: ${noVat.length} на ${euro(noVat.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n).toString())} — если фактура с IVA есть, внесите базу и IVA.`],
    [charged, `IVA, начисленный поставщиком ЕС без NIF-IVA, не вычитается: ${charged}.`],
    [foreign, `Списания и счета не в EUR: ${foreign}.`],
    [missing, `Счета с IVA без суммы IVA в расходе: ${missing}.`],
    [clients, `Клиенты без режима IVA: ${clients}.`],
    [count(row => row.treatment === "isp" || row.treatment === "eu_services"),
      "Курс: база самоначисления — сумма списания в EUR по курсу банка, в декларации мог быть курс счёта."],
    [view.carry.note.startsWith("Перенос неизвестен") ? 1 : 0, view.carry.note],
  ];
  return parts.filter(([n]) => n > 0).map(([, text]) => text);
}

const irpfReasons = [
  "Оценка 130 не учитывает вычеты среза B: амортизацию, Amazon Business, расходы без связи с операцией.",
  "Доход в оценке — по дате поступления оплаты, в декларации — по дате счёта.",
];

export function reconcileYear(input: Input): ReconcileView {
  const rows: ReconcileRow[] = [];
  for (const quarter of input.quarters) {
    const view = input.vat.find(row => row.quarter === quarter) ?? null;
    const pairs: [ReconcileRow["model"], string | null, () => string[]][] = [
      ["303", view?.resultMinor ?? null, () => view ? vatReasons(view) : []],
      ["130", input.irpf.find(row => row.quarter === quarter)?.estimateMinor ?? null, () => irpfReasons],
    ];
    for (const [model, ledgerMinor, reasons] of pairs) {
      const own = filedOf(model, quarter, input.filed);
      const before = input.activityFrom && periodFor(input.year, quarter * 3, "quarterly").through < input.activityFrom;
      const dueOn = view?.dueOn ?? null;
      const filed = own.id || own.minor !== null ? own
        : before ? { ...own, source: `До начала деятельности (${dayText(input.activityFrom!)})` }
          : input.today && dueOn && input.today <= dueOn ? { ...own, source: `Срок подачи ${dayText(dueOn)}` } : own;
      const differenceMinor = ledgerMinor === null || filed.minor === null ? null : (BigInt(ledgerMinor) - BigInt(filed.minor)).toString();
      rows.push({ quarter, model, declarationId: filed.id, ledgerMinor, filedMinor: filed.minor, differenceMinor, filedSource: filed.source,
        reasons: differenceMinor === null || differenceMinor === "0" ? [] : reasons() });
    }
  }
  return { year: input.year, rows, review: "needs_review",
    notes: ["Разница = оценка Ledger − поданное. Поданная декларация главнее оценки; причины — вероятные, по данным Ledger."] };
}
