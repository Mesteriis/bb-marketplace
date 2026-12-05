// Modelo 349 of a quarter: intra-EU services sold (key S) and bought (key I), one line per counterparty and key.
import type { Form349, VatRow } from "./contract.ts";

export function form349Of(rows: readonly VatRow[]): Form349 {
  const lines = new Map<string, Form349["rows"][number]>();
  const stateless: string[] = [];
  // A voided invoice of an earlier quarter (a negative sale) is no line here: 349 corrects it by a rectification.
  const corrections: string[] = [];
  for (const row of rows) {
    const key = row.treatment === "eu_b2b" ? "S" : row.treatment === "eu_services" ? "I" : null;
    if (!key) continue;
    if (row.baseMinor.startsWith("-")) {
      if (!corrections.includes(row.reference ?? row.title)) corrections.push(row.reference ?? row.title);
      continue;
    }
    if (!row.country) {
      if (!stateless.includes(row.title)) stateless.push(row.title);
      continue;
    }
    const id = JSON.stringify([key, row.country, row.vatNumber, row.title]);
    const line = lines.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, baseMinor: "0" };
    lines.set(id, { ...line, baseMinor: (BigInt(line.baseMinor) + BigInt(row.baseMinor)).toString() });
  }
  const result = [...lines.values()].sort((a, b) => a.key.localeCompare(b.key) || a.name.localeCompare(b.name));
  const corrected = corrections.map(reference => `Счёт № ${reference} аннулирован: исправьте 349 его квартала (rectificación), в этом квартале строки нет.`);
  if (!result.length && !stateless.length && !corrections.length) return { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] };
  return { needed: true, rows: result, notes: [
    ...stateless.map(name => `Нет страны у «${name}»: укажите её в «Клиентах» — без неё строка 349 не собирается.`),
    ...result.filter(row => !row.vatNumber).map(row => `Нет номера НДС у «${row.name}»: сверьте перед подачей 349.`),
    ...corrected,
  ] };
}
