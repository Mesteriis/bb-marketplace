// Masking after review 1 of L1: matching over the normalized text (line breaks, spaces, dots, dashes, case inside an
// identifier), the safety rule [НОМЕР-n] over every run of 7+ digits that is not a date, a sum, a percent or a term,
// addresses as [АДРЕС-n], label-like strings of the contract itself escaped. The 68 records are the reviewer's own
// (review-probes/mask-probe.ts); the generator varies their case, separators and line breaks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskIdentifiers, unmask } from "../../src/core/contract-review/masking.ts";

const records: [string, string][] = [
  ["NIE обычный", "X1234567L"], ["NIE строчные", "x1234567l"], ["NIE пробелы", "X 1234567 L"], ["NIE дефисы", "X-1234567-L"],
  ["NIE точки", "X.1234567.L"], ["NIE группами", "X 123 45 67 L"], ["DNI", "12345678Z"], ["DNI строчная", "12345678z"],
  ["DNI точки", "12.345.678-Z"], ["DNI пробелы", "12 345 678 Z"], ["CIF", "B12345678"], ["CIF дефис/точки", "B-12.345.678"],
  ["CIF строчная", "b12345678"], ["NIF с ES (VAT ES)", "ESB12345678"], ["VAT DE", "DE123456789"], ["VAT FR", "FR12345678901"],
  ["VAT IT", "IT12345678901"], ["паспорт ES с словом", "Pasaporte nº PAA123456"], ["паспорт без слова", "AB1234567"],
  ["паспорт US", "passport number 123456789"], ["паспорт РФ", "паспорт 45 06 123456"], ["загранпаспорт РФ", "загранпаспорт 75 1234567"],
  ["ИНН с меткой", "ИНН 7707083893"], ["ИНН без метки", "7707083893"], ["ИНН физлица без метки", "500100732259"],
  ["ИНН/КПП", "ИНН/КПП 7707083893/773601001"], ["ОГРН", "ОГРН 1027700132195"], ["ОГРНИП", "ОГРНИП 304500116000157"],
  ["СНИЛС", "СНИЛС 112-233-445 95"], ["IBAN слитно", "ES9121000418450200051332"], ["IBAN пробелы", "ES91 2100 0418 4502 0005 1332"],
  ["IBAN строчные", "es91 2100 0418 4502 0005 1332"], ["IBAN дефисы", "ES91-2100-0418-4502-0005-1332"], ["IBAN пробел после страны", "ES 91 2100 0418 4502 0005 1332"],
  ["IBAN DE", "DE89 3704 0044 0532 0130 00"], ["р/с РФ слитно", "40702810900000012345"], ["р/с РФ с пробелами без слова", "40702 810 9 0000 0012345"],
  ["р/с со словом", "р/с 40702810900000012345"], ["к/с", "к/с 30101810400000000225"], ["БИК РФ", "БИК 044525225"],
  ["SWIFT/BIC", "SWIFT: CAIXESBBXXX"], ["BIC без слова", "BBVAESMMXXX"], ["US account+routing", "Account No. 000123456789, routing 021000021"],
  ["EIN", "EIN 12-3456789"], ["SSN", "SSN 123-45-6789"], ["телефон +34", "+34 600 123 456"], ["телефон 0034", "0034 600 12 34 56"],
  ["телефон ES 9 цифр", "600123456"], ["телефон ES пары", "600 12 34 56"], ["телефон РФ 8()", "8 (916) 123-45-67"], ["телефон РФ +7", "+7 (916) 123-45-67"],
  ["телефон US ()", "(555) 123-4567"], ["телефон US точки", "555.123.4567"], ["телефон US дефисы", "555-123-4567"], ["телефон с tel:", "tel. 912345678"],
  ["почта", "juan.ficticio@example.com"], ["почта ЗАГЛАВНЫЕ", "JUAN@EXAMPLE.COM"], ["почта с пробелами вокруг @", "juan @ example.com"],
  ["адрес ES", "Calle Mayor 5, 28013 Madrid"], ["адрес ES C.", "C. Mayor, 5, 3º B"], ["адрес Gran Vía", "Gran Vía 28, 4º izq"], ["адрес c/ строчная", "c/ Mayor 5"],
  ["адрес US", "1600 Example Street, Austin, TX 78701"], ["адрес US Suite", "500 Main St Suite 400, Austin, TX 78701"], ["адрес РФ", "г. Москва, ул. Ленина, д. 1, кв. 2"],
  ["адрес РФ 2", "125009, Москва, Тверская улица, дом 7"], ["номер договора", "Contrato nº 2026/0457"], ["номер договора РФ", "Договор № 17-04/2026"],
];

/** Separators of an identifier, removed before looking for its digits. */
const stripped = (text: string) => text.replace(/[\s.\-/() ]/gu, "");
/** Every window of 7 digits of the record: none may reach the task. */
function windows(value: string) {
  const digits = value.replace(/\D/gu, "");
  return digits.length < 7 ? [] : Array.from({ length: digits.length - 6 }, (_, index) => digits.slice(index, index + 7));
}
function leaks(value: string, masked: string) {
  const plain = stripped(masked);
  return windows(value).filter(window => plain.includes(window));
}

test("68 записей проверяющего: ни одна не уходит открытой, ни одно окно из 7 цифр не остаётся; обратная подстановка точна", () => {
  const open: string[] = [];
  for (const [name, value] of records) {
    const text = `Party data: ${value}. End.`;
    const { masked, labels } = maskIdentifiers(text);
    if (masked.includes(value) || leaks(value, masked).length) open.push(`${name}: ${masked}`);
    assert.equal(unmask(masked, labels), text, name);
  }
  assert.deepEqual(open, []);
});

test("метки по видам там, где вид распознан; остальное — [НОМЕР-n] и [АДРЕС-n]", () => {
  const kinds = (value: string) => maskIdentifiers(`Data: ${value}. End.`).masked.replace(/^Data: /u, "").replace(/\. End\.$/u, "");
  assert.equal(kinds("x1234567l"), "[NIE-1]");
  assert.equal(kinds("12.345.678-Z"), "[DNI-1]");
  assert.equal(kinds("B-12.345.678"), "[NIF-1]");
  assert.equal(kinds("es91 2100 0418 4502 0005 1332"), "[IBAN-1]");
  assert.equal(kinds("SWIFT: CAIXESBBXXX"), "SWIFT: [SWIFT-1]");
  assert.equal(kinds("600 12 34 56"), "[PHONE-1]");
  assert.equal(kinds("8 (916) 123-45-67"), "[PHONE-1]");
  assert.equal(kinds("juan @ example.com"), "[EMAIL-1]");
  assert.equal(kinds("ОГРН 1027700132195"), "ОГРН [НОМЕР-1]");
  assert.equal(kinds("Договор № 17-04/2026"), "Договор № [НОМЕР-1]");
  assert.equal(kinds("г. Москва, ул. Ленина, д. 1, кв. 2"), "[АДРЕС-1]");
  assert.equal(kinds("C. Mayor, 5, 3º B"), "[АДРЕС-1]");
});

test("перенос строки внутри идентификатора (PDF, узкая колонка, перенос по дефису) не мешает", () => {
  for (const text of ["to IBAN ES91\n2100 0418 4502 0005 1332.", "NIE X12345\n67L.", "mail juan.ficticio@exam-\nple.com now", "IBAN ES91-\n2100-0418-4502-0005-1332"]) {
    const { masked, labels } = maskIdentifiers(text);
    assert.deepEqual(leaks(text, masked), [], text);
    assert.equal(/ficticio|exam-/u.test(masked), false, masked);
    assert.equal(unmask(masked, labels), text);
  }
  assert.equal(maskIdentifiers("to IBAN ES91\n2100 0418 4502 0005 1332.").masked, "to IBAN [IBAN-1].");
});

/** A deterministic generator: the same seed gives the same variants. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const separators = [" ", "\n", "  ", " ", "-", ".", " \n "];
function variant(value: string, next: () => number) {
  let out = next() < 0.5 ? value.toUpperCase() : next() < 0.5 ? value.toLowerCase() : value;
  out = out.replace(/[ \-.]/gu, separator => next() < 0.5 ? separators[Math.floor(next() * separators.length)] : separator);
  if (next() < 0.6 && out.length > 3) {
    const at = 1 + Math.floor(next() * (out.length - 2));
    out = `${out.slice(0, at)}\n${out.slice(at)}`;
  }
  return out;
}

test("свойство: регистр, разделители, переносы — в задании нет ни одного окна из 7 цифр исходных записей", () => {
  const next = random(20261206);
  const open: string[] = [];
  for (let round = 0; round < 100; round++) {
    for (const [name, value] of records) {
      const shaped = variant(value, next);
      const { masked, labels } = maskIdentifiers(`Datos: ${shaped}; fin.`);
      const found = leaks(value, masked);
      if (found.length) open.push(`${name}: ${JSON.stringify(shaped)} → ${JSON.stringify(masked)}`);
      assert.equal(unmask(masked, labels), `Datos: ${shaped}; fin.`);
    }
  }
  assert.deepEqual(open.slice(0, 10), []);
});

test("обратное: суммы, даты, сроки, проценты и номера пунктов остаются читаемыми", () => {
  const text = [
    "2.1 The fee is 1.000.000,00 € (EUR 12 500) or USD 2,500,000 or 1 250 000 euros.",
    "3.4 Payment within 60 days, by 06.12.2026 or 2026-12-31 or 31/12/2026; 15 % IRPF; 7 %.",
    "Сумма 10 000 000 рублей; 12 500 000 USD; € 12 345 678; 12.345.678,90 €; 900 000 000 euros.",
    "La renta será de 900 euros, durante 24 meses, plazo de 30 días. Penalización 10.000.000 €.",
    "7.1.2 applies; see 12.4.3 and 1.1 1.2 1.3 1.4 1.5; clauses 2.1, 2.2.",
  ].join("\n");
  assert.equal(maskIdentifiers(text).masked, text);
});

test("строка в формате метки в самом договоре экранируется и не становится настоящим значением", () => {
  const text = "Пункт 1. [NIF-1] — поддельная метка в договоре. NIF real: B12345678. [IBAN-7] в тексте.";
  const { masked, labels } = maskIdentifiers(text);
  assert.equal(masked.includes("[NIF-1] —"), false);
  assert.equal(unmask(masked, labels), text);
  // A model that copies the escaped label back gets the literal string, never the real NIF.
  const escaped = /\[ТЕКСТ-1\]/u.exec(masked)?.[0];
  assert.equal(escaped, "[ТЕКСТ-1]");
  assert.equal(unmask(`Редакция: ${escaped}`, labels), "Редакция: [NIF-1]");
  assert.equal(unmask("Редакция: [NIF-1]", labels), "Редакция: B12345678");
});
