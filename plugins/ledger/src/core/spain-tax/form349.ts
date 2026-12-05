// Modelo 349 of a quarter: intra-EU services sold (key S) and bought (key I), one line per counterparty and key.
// A voided sale of the same quarter nets with it (a line netted to zero is left out). A voided sale of an earlier,
// already filed quarter is no line here but a rectification of that quarter: the base declared then and the base it
// is now (AEAT, manual del IVA, modelo 349, «Rectificaciones»).
import type { Form349, VatRow } from "./contract.ts";

const keyOf = (row: VatRow) => row.treatment === "eu_b2b" ? "S" : row.treatment === "eu_services" ? "I" : null;

export function form349Of(rows: readonly VatRow[]): Form349 {
  const lines = new Map<string, Form349["rows"][number] & { netted: boolean }>();
  const fixes = new Map<string, NonNullable<Form349["rectifications"]>[number]>();
  const stateless: string[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!row.country) {
      if (!stateless.includes(row.title)) stateless.push(row.title);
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
    const id = JSON.stringify([key, row.country, row.vatNumber, row.title]);
    const line = lines.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, baseMinor: "0", netted: false };
    lines.set(id, { ...line, baseMinor: (BigInt(line.baseMinor) + BigInt(row.baseMinor)).toString(),
      netted: line.netted || (row.kind === "sale" && row.baseMinor.startsWith("-")) });
  }
  const result = [...lines.values()].filter(line => !(line.netted && line.baseMinor === "0")).map(({ netted: _netted, ...line }) => line)
    .sort((a, b) => a.key.localeCompare(b.key) || a.name.localeCompare(b.name));
  const rectifications = [...fixes.values()].sort((a, b) => a.year - b.year || a.period.localeCompare(b.period) || a.name.localeCompare(b.name));
  if (!result.length && !stateless.length && !rectifications.length) {
    return { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] };
  }
  return { needed: true, rows: result, ...rectifications.length ? { rectifications } : {}, notes: [
    ...stateless.map(name => `Нет страны у «${name}»: укажите её в «Клиентах» — без неё строка 349 не собирается.`),
    ...result.filter(row => !row.vatNumber).map(row => `Нет номера НДС у «${row.name}»: сверьте перед подачей 349.`),
    ...rectifications.map(row => `Rectificación ${row.period} ${row.year} для «${row.name}»: заявлено ${row.declaredMinor}, исправленная база ${row.correctedMinor} (минорные единицы).`),
  ] };
}
