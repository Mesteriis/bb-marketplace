// A filed 303 keeps the quarter as it was filed (rows, casillas, result). What appeared or changed later for that quarter
// is listed apart with its base and IVA. A filing the owner recorded (review 3 of the K1 audit) has a list of documents:
// a document of the quarter the list does not hold «не вошло» and counts once in the period of its correction
// (placement.ts); a listed document that changed after the filing is shown apart and never applied — a complementaria is
// the owner's decision. A row of 349 alone is not 303's: 349 keeps its own filing.
import type { VatQuarterView, VatRow } from "./contract.ts";
import { dayText, euro, romanQuarter } from "./text.ts";
import { carryUnknownIssue } from "./quarter.ts";

const vatOf = (row: VatRow) => BigInt(row.kind === "sale" ? row.outputMinor : row.deductibleMinor);

/** The filed quarter with what is different now listed apart. */
export function applyFiledVat(live: VatQuarterView, filed: { at: string; view: VatQuarterView; reason: "declaration" | "result" | "migration";
  filedResultMinor: string | null;
  /** The rows of the quarter's own documents its list does not hold (counted in the period of their correction). */
  outside?: readonly VatRow[];
  /** A filing the owner recorded with its list, not a view fixed before. */
  recorded?: boolean;
  /** Sales its list lacks (review 5): corrected by an autoliquidación of this period, never carried to the next 303. */
  complementary?: readonly VatRow[];
  /** Rectificativas recorded filed (review 6): their documents are the composition after them, said with each, not changes. */
  amended?: readonly { filedOn: string; resultMinor: string | null; rows: readonly VatRow[] }[];
  /** A provisional list (review 4 of the K1 audit): the declaration is in the archive (its document's day), the filing not
   *  recorded — what the list does not hold is held, counted nowhere until the owner records the filing. */
  provisional?: { documentOn: string | null;
    /** Corrections made after the archive document's day (review 5): not in the filed form, counted in their own period. */
    moved?: readonly VatRow[] } }): VatQuarterView {
  const of303 = (row: VatRow) => row.form !== "349";
  const before = new Map(filed.view.rows.filter(of303).map(row => [`${row.kind}:${row.id}`, row]));
  const amendedKeys = new Set((filed.amended ?? []).flatMap(item => item.rows.map(row => `${row.kind}:${row.id}`)));
  const now = new Map(live.rows.filter(of303).filter(row => !amendedKeys.has(`${row.kind}:${row.id}`)).map(row => [`${row.kind}:${row.id}`, row]));
  const rows: NonNullable<VatQuarterView["afterFiling"]>["rows"] = [];
  const outside: typeof rows = (filed.outside ?? []).filter(of303).filter(row => !now.has(`${row.kind}:${row.id}`) && !before.has(`${row.kind}:${row.id}`))
    .map(row => ({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: row.baseMinor, vatMinor: vatOf(row).toString() }));
  const omitted: typeof rows = (filed.complementary ?? []).filter(of303).filter(row => !now.has(`${row.kind}:${row.id}`) && !before.has(`${row.kind}:${row.id}`))
    .map(row => ({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: row.baseMinor, vatMinor: vatOf(row).toString() }));
  // A row in another currency without its sum in EUR stood outside the boxes: 0 € of the form, not its foreign amount
  // (fx income, review 1, finding 4 — a rate entered after the filing changes the base by its whole EUR).
  const euroBase = (row: VatRow | undefined) => !row || row.treatment === "foreign_currency" ? 0n : BigInt(row.baseMinor);
  for (const [key, row] of now) {
    const was = before.get(key);
    const base = euroBase(row) - euroBase(was);
    const vat = vatOf(row) - (was ? vatOf(was) : 0n);
    if (base !== 0n || vat !== 0n) rows.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: base.toString(), vatMinor: vat.toString() });
  }
  for (const [key, row] of before) {
    // Gone since the filing: a row that stood outside the boxes (another currency without EUR) changed nothing of the form.
    if (now.has(key) || (row.treatment === "foreign_currency" && vatOf(row) === 0n)) continue;
    rows.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: (-euroBase(row)).toString(), vatMinor: (-vatOf(row)).toString() });
  }
  const total = (list: typeof rows, field: "baseMinor" | "vatMinor") => list.reduce((sum, row) => sum + BigInt(row[field]), 0n);
  // A recorded filing: what the list does not hold, then what changed in what it holds — each said for what it is.
  const amendedText = (filed.amended ?? []).filter(item => item.rows.length).map(item => {
    const base = item.rows.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n);
    const vat = item.rows.reduce((sum, row) => sum + vatOf(row), 0n);
    return `Rectificativa подана ${dayText(item.filedOn)} — ${item.rows.length}, база ${euro(base.toString())}, IVA ${euro(vat.toString())}`
      + `${item.resultMinor === null ? "" : `, результат ${euro(item.resultMinor)}`}: состав после rectificativa — исходный список и эти документы.`;
  }).join(" ");
  const recordedText = [
    omitted.length ? `Не вошло в декларацию — ${omitted.length}, база ${euro(total(omitted, "baseMinor").toString())}, IVA ${euro(total(omitted, "vatMinor").toString())}: подаётся autoliquidación rectificativa за этот период (ст. 120.3 и 122.2 LGT, ст. 74 bis RIVA) — в следующую 303 не переносится.` : "",
    outside.length ? `Не вошло в декларацию — ${outside.length}, база ${euro(total(outside, "baseMinor").toString())}, IVA ${euro(total(outside, "vatMinor").toString())}: учтено в периоде исправления.` : "",
    rows.length ? `Изменилось после подачи — ${rows.length}, база ${euro(total(rows, "baseMinor").toString())}, IVA ${euro(total(rows, "vatMinor").toString())}: в поданной форме прежние цифры; поправка следующим периодом или complementaria — решение владельца, Ledger ничего не применяет сам.` : "",
  ].filter(Boolean).join(" ");
  // Provisional: the declaration is in the archive, the owner has not said what it held.
  const moved = (filed.provisional?.moved ?? []).filter(of303);
  const movedVat = moved.reduce((sum, row) => sum + vatOf(row), 0n);
  const movedBase = moved.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n);
  const provisionalText = [
    moved.length ? `Исправления после документа архива — ${moved.length}, база ${euro(movedBase.toString())}, IVA ${euro(movedVat.toString())}: в поданной форме их быть не могло — учтены в периоде исправления.` : "",
    outside.length ? `Не вошло в предварительный состав — ${outside.length}, база ${euro(total(outside, "baseMinor").toString())}, IVA ${euro(total(outside, "vatMinor").toString())}: подача не подтверждена — не учтено ни в одном периоде, пока вы не запишете подачу.` : "",
    rows.length ? `Изменилось после документа архива — ${rows.length}, база ${euro(total(rows, "baseMinor").toString())}, IVA ${euro(total(rows, "vatMinor").toString())}: подача не подтверждена — в предварительном составе прежние цифры.` : "",
  ].filter(Boolean).join(" ");
  // Fixed at the update: whether such a document was in the filed form is not known; it counts once, in its correction's period.
  const unknownText = outside.length ? `После фиксации при обновлении появилось — ${outside.length}, база ${euro(total(outside, "baseMinor").toString())}, IVA ${euro(total(outside, "vatMinor").toString())}: вошло ли это в поданную декларацию, Ledger не знает — учтено в периоде исправления, сверьте с поданной формой.` : "";
  const fixedRows = rows.length;
  const fixedBase = total(rows, "baseMinor");
  const fixedVat = total(rows, "vatMinor");
  rows.push(...outside, ...omitted);
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const base = total(rows, "baseMinor");
  const vat = total(rows, "vatMinor");
  const day = dayText(filed.at.slice(0, 10));
  // Fixed at the update of a quarter filed before it: whether a later row was in the filed form cannot be known.
  const changes = filed.provisional ? provisionalText || "После документа архива ничего не изменилось."
    : filed.recorded ? recordedText || "После подачи ничего не изменилось."
    : !rows.length ? filed.reason === "migration" ? "" : "После фиксации ничего не изменилось."
    : [!fixedRows ? "" : filed.reason === "migration"
      ? `После фиксации при обновлении изменилось — ${fixedRows}, база ${euro(fixedBase.toString())}, IVA ${euro(fixedVat.toString())}: вошло ли это в поданную декларацию, Ledger не знает — сверьте с поданной формой. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`
      : `После фиксации изменилось — ${fixedRows}, база ${euro(fixedBase.toString())}, IVA ${euro(fixedVat.toString())}: в поданной форме прежние цифры. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`,
    unknownText].filter(Boolean).join(" ");
  // The entered result against the fixed composition: a difference is shown, never hidden.
  const fixedResult = filed.view.resultMinor;
  const difference = filed.filedResultMinor !== null && fixedResult !== null && filed.filedResultMinor !== fixedResult
    ? `Внесённый результат подачи ${euro(filed.filedResultMinor)}, по зафиксированному составу ${euro(fixedResult)} — расхождение ${euro(
      (BigInt(fixedResult) - BigInt(filed.filedResultMinor) < 0n ? BigInt(filed.filedResultMinor) - BigInt(fixedResult) : BigInt(fixedResult) - BigInt(filed.filedResultMinor)).toString())}: сверьте с поданной формой.`
    : null;
  const documentOn = filed.provisional?.documentOn;
  const head = filed.provisional ? `В архиве AEAT есть декларация 303${documentOn ? ` (документ от ${dayText(documentOn)})` : ""}, подача не записана: `
      + `состав взят предварительно ${day} — подтвердите его в «Подаче декларации».`
    : filed.recorded ? `Подача записана ${day}: состав декларации — список документов, подтверждённый при записи.`
    : filed.reason !== "migration" ? `Зафиксировано ${day} (запись в архиве AEAT).`
    : filed.filedResultMinor === null
      ? `Подан до обновления Ledger: зафиксировано при обновлении ${day}, цифры подачи не внесены — внесите результат поданной формы.`
      : `Подан до обновления Ledger: состав зафиксирован при обновлении ${day} по данным на ту дату.`;
  const note = [head, difference, amendedText, changes].filter(Boolean).join(" ");
  const own = `${romanQuarter[filed.view.quarter - 1]} квартал ${filed.view.year}`;
  const carried = carryAfterFiling(filed.view, live);
  const issues = [...filed.view.issues.filter(issue => !(carried && issue === carryUnknownIssue)),
    ...difference ? [`${own}: ${difference}`] : [], ...carried?.issue ? [`${own}: ${carried.issue}`] : []];
  return { ...filed.view, ...carried ? { carry: { ...filed.view.carry, note: carried.note } } : {}, issues, afterFiling: { filedAt: filed.at, basis: filed.reason, filedResultMinor: filed.filedResultMinor, rows,
    baseMinor: base.toString(), vatMinor: vat.toString(), note, ...filed.provisional ? { unconfirmed: true as const } : {} } };
}

/**
 * The carry of a filed quarter when the result of the 303 before it came, or changed, after its composition was fixed
 * (review of slice A, finding 1): the filed figures stay, the note says what was fixed, what the entered result gives now
 * and that the owner decides. `null` — nothing to say (the carry as fixed is what the result gives, or it is still unknown).
 */
function carryAfterFiling(fixed: VatQuarterView, live: VatQuarterView) {
  const wasUnknown = fixed.issues.includes(carryUnknownIssue);
  if (live.issues.includes(carryUnknownIssue) || (!wasUnknown && live.carry.inMinor === fixed.carry.inMinor)) return null;
  // The late result carries what was fixed (nothing, say): nothing to check — the result's own note, no issue.
  if (live.carry.inMinor === fixed.carry.inMinor) return { note: live.carry.note, issue: null };
  const previous = fixed.quarter === 1 ? { year: fixed.year - 1, quarter: 4 } : { year: fixed.year, quarter: fixed.quarter - 1 };
  const name = `${romanQuarter[previous.quarter - 1]} квартал ${previous.year}`;
  const at = `${romanQuarter[previous.quarter - 1]} квартала ${previous.year}`;
  return {
    note: `В зафиксированном составе перенос ${euro(fixed.carry.inMinor)}: результат поданной 303 за ${name} ${wasUnknown ? "внесён" : "изменён"} после фиксации. `
      + `По внесённому результату — ${euro(live.carry.inMinor)} (${live.carry.note}) В поданной форме — то, что в ней указано: сверьте; `
      + "поправка следующим периодом или complementaria — решение владельца, Ledger ничего не применяет сам.",
    issue: `перенос из ${at} в зафиксированном составе ${euro(fixed.carry.inMinor)}, по внесённому результату ${euro(live.carry.inMinor)} — сверьте с поданной формой.`,
  };
}
