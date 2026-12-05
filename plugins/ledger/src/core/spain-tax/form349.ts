// Modelo 349 of a quarter: intra-EU services sold (key S) and bought (key I), one line per counterparty and key.
import type { Form349, VatRow } from "./contract.ts";

export function form349Of(rows: readonly VatRow[]): Form349 {
  const lines = new Map<string, Form349["rows"][number]>();
  const stateless: string[] = [];
  const names = new Map<string, string[]>();
  for (const row of rows) {
    const key = row.treatment === "eu_b2b" ? "S" : row.treatment === "eu_services" ? "I" : null;
    if (!key) continue;
    if (!row.country) {
      if (!stateless.includes(row.title)) stateless.push(row.title);
      continue;
    }
    // One line per «NIF operador comunitario» and key (AEAT, instructions of model 349); the name only tells apart lines
    // without a NIF-IVA. The first spelling is shown; other spellings of the same NIF-IVA are said for the check.
    const nif = row.vatNumber?.replace(/\s+/gu, "").toUpperCase() ?? null;
    const id = nif ? JSON.stringify([key, nif]) : JSON.stringify([key, row.country, null, row.title]);
    const line = lines.get(id) ?? { key, country: row.country, vatNumber: row.vatNumber, name: row.title, baseMinor: "0" };
    lines.set(id, { ...line, baseMinor: (BigInt(line.baseMinor) + BigInt(row.baseMinor)).toString() });
    if (nif) names.set(id, [...new Set([...names.get(id) ?? [], row.title])]);
  }
  const result = [...lines.values()].sort((a, b) => a.key.localeCompare(b.key) || a.name.localeCompare(b.name));
  if (!result.length && !stateless.length) return { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] };
  return { needed: true, rows: result, notes: [
    ...stateless.map(name => `Нет страны у «${name}»: укажите её в «Клиентах» — без неё строка 349 не собирается.`),
    ...result.filter(row => !row.vatNumber).map(row => `Нет номера НДС у «${row.name}»: сверьте перед подачей 349.`),
    ...[...names.entries()].filter(([, list]) => list.length > 1).map(([id, list]) =>
      `Один NIF-IVA ${JSON.parse(id)[1]} под разными именами: ${list.map(name => `«${name}»`).join(", ")} — строка 349 одна, сверьте имя.`),
  ] };
}
