/** Russian plural forms: [one, few, many] — «задача», «задачи», «задач». */
export type PluralForms = readonly [one: string, few: string, many: string];

export function plural(n: number, forms: PluralForms): string {
  if (!Number.isFinite(n)) throw new Error(`plural: число должно быть конечным, получено ${String(n)}`);
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return forms[1];
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}
