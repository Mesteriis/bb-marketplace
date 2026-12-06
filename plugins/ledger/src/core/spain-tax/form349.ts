// Modelo 349 of a quarter: intra-EU services sold (key S) and bought (key I), one line per counterparty and key.
// A voided sale of the same quarter nets with it (a line netted to zero is left out). A voided sale of an earlier,
// already filed quarter is no line here but a rectification of that quarter: the base declared then and the base it
// is now (AEAT, manual del IVA, modelo 349, «Rectificaciones»).
// An operation a filed 349 of its period did not hold at all (review 4 of the K1 audit) is no rectification and no line
// of this quarter: it is filed by a complementaria of its own period (RIVA arts. 78–81, Orden EHA/769/2010) — said apart.
import type { Form349, VatRow } from "./contract.ts";
import { euro } from "./text.ts";

const keyOf = (row: VatRow) => row.treatment === "eu_b2b" ? "S" : row.treatment === "eu_services" ? "I" : null;

export function form349Of(rows: readonly VatRow[]): Form349 {
  const lines = new Map<string, Form349["rows"][number] & { netted: boolean }>();
  const fixes = new Map<string, NonNullable<Form349["rectifications"]>[number]>();
  const late = new Map<string, NonNullable<Form349["complementary"]>[number]>();
  const stateless: string[] = [];
  const names = new Map<string, string[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!row.country) {
      if (!stateless.includes(row.title)) stateless.push(row.title);
      continue;
    }
    if (row.late) {
      const { year, quarter } = row.late;
      const id = JSON.stringify([key, row.country, row.vatNumber, row.title, year, quarter]);
      const line = late.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, year, period: `${quarter}T`, baseMinor: "0" };
      late.set(id, { ...line, baseMinor: (BigInt(line.baseMinor) + BigInt(row.baseMinor)).toString() });
      continue;
    }
    if (row.rectifies) {
      const { year, quarter, declaredMinor } = row.rectifies;
      const id = JSON.stringify([key, row.country, row.vatNumber, row.title, year, quarter]);
      const fix = fixes.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, year, period: `${quarter}T`,
        declaredMinor, correctedMinor: declaredMinor };
      fixes.set(id, { ...fix, correctedMinor: (BigInt(fix.correctedMinor) + BigInt(row.baseMinor)).toString() });
      continue;
    }
    // One line per «NIF operador comunitario» and key (AEAT, instructions of model 349); the name only tells apart lines
    // without a NIF-IVA. The first spelling is shown; other spellings of the same NIF-IVA are said for the check.
    const nif = row.vatNumber?.replace(/\s+/gu, "").toUpperCase() ?? null;
    const id = nif ? JSON.stringify([key, nif]) : JSON.stringify([key, row.country, null, row.title]);
    const line = lines.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, baseMinor: "0", netted: false };
    lines.set(id, { ...line, baseMinor: (BigInt(line.baseMinor) + BigInt(row.baseMinor)).toString(),
      netted: line.netted || (row.kind === "sale" && row.baseMinor.startsWith("-")) });
    if (nif) names.set(id, [...new Set([...names.get(id) ?? [], row.title])]);
  }
  const result = [...lines.values()].filter(line => !(line.netted && line.baseMinor === "0")).map(({ netted: _netted, ...line }) => line)
    .sort((a, b) => a.key.localeCompare(b.key) || a.name.localeCompare(b.name));
  const rectifications = [...fixes.values()].sort((a, b) => a.year - b.year || a.period.localeCompare(b.period) || a.name.localeCompare(b.name));
  const complementary = [...late.values()].sort((a, b) => a.year - b.year || a.period.localeCompare(b.period) || a.key.localeCompare(b.key)
    || a.name.localeCompare(b.name));
  const apart = complementary.length ? { complementary } : {};
  const lateNotes = complementary.map(row => `Не вошло в поданную 349 за ${row.period} ${row.year} — «${row.name}», ключ ${row.key}, база ${euro(row.baseMinor)}: `
    + "подаётся complementaria за тот период (ст. 78–81 RIVA, Orden EHA/769/2010), в сумму этого квартала не входит.");
  if (!result.length && !stateless.length && !rectifications.length) {
    return { needed: false, rows: [], ...apart, notes: [...complementary.length ? [] : ["Контрагентов из ЕС в квартале нет: 349 не нужна."], ...lateNotes] };
  }
  return { needed: true, rows: result, ...rectifications.length ? { rectifications } : {}, ...apart, notes: [
    ...stateless.map(name => `Нет страны у «${name}»: укажите её в «Клиентах» — без неё строка 349 не собирается.`),
    ...result.filter(row => !row.vatNumber).map(row => `Нет номера НДС у «${row.name}»: сверьте перед подачей 349.`),
    ...[...names.entries()].filter(([, list]) => list.length > 1).map(([id, list]) =>
      `Один NIF-IVA ${JSON.parse(id)[1]} под разными именами: ${list.map(name => `«${name}»`).join(", ")} — строка 349 одна, сверьте имя.`),
    ...rectifications.map(row => `Rectificación ${row.period} ${row.year} для «${row.name}»: заявлено ${row.declaredMinor}, исправленная база ${row.correctedMinor} (минорные единицы).`),
    ...lateNotes,
  ] };
}
