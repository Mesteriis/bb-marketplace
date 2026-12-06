// Masking after review 2 of L1 — the coordinator's rule: Ledger hides ONLY numbers it recognizes exactly, by format AND
// checksum (IBAN mod 97, card numbers by Luhn, NIF/NIE/DNI by the mod-23 letter, CIF by its control character, ИНН 10/12
// and СНИЛС by their control digits) and e-mail addresses. The text is brought to a canonical form first: NFKC, any
// separator between groups ignored inside a candidate, case ignored. Both directions are properties:
//   (a) completeness — valid numbers of every kind × every separator, case, NFKC forms, line and page breaks never reach
//       the task (compared by letters and digits without separators);
//   (b) precision — the reviewer's literals (norms, sums, dates, periods, clause numbers) and three training contracts give
//       no false label; a number with a wrong checksum stays as written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikeSum, maskIdentifiers, unmask } from "../../src/core/contract-review/masking.ts";
import { leaseText, servicesText } from "./fixtures.ts";
import { enContract, esContract, ruContract } from "./review2-contracts.ts";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const next = random(20261206);
const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
const digits = (count: number) => Array.from({ length: count }, () => String(Math.floor(next() * 10))).join("");
const letters = (count: number) => Array.from({ length: count }, () => String.fromCharCode(65 + Math.floor(next() * 26))).join("");

/** IBAN check digits by ISO 13616 (98 − mod 97 of BBAN + country + 00). */
function iban(country: string, bban: string) {
  const numeric = `${bban}${country}00`.replace(/[A-Z]/gu, char => String(char.charCodeAt(0) - 55));
  const mod = [...numeric].reduce((rest, char) => (rest * 10 + Number(char)) % 97, 0);
  return `${country}${String(98 - mod).padStart(2, "0")}${bban}`;
}
const ibanMakers: (() => string)[] = [
  () => iban("ES", digits(20)), () => iban("DE", digits(18)), () => iban("FR", digits(10) + letters(1) + digits(12)),
  () => iban("GB", letters(4) + digits(14)), () => iban("IT", letters(1) + digits(22)), () => iban("NL", letters(4) + digits(10)),
  () => iban("PT", digits(21)), () => iban("BE", digits(12)), () => iban("CH", digits(17)), () => iban("NO", digits(11)),
  () => iban("MT", letters(4) + digits(5) + digits(18)), () => iban("UA", digits(25)),
];
function luhn(body: string) {
  const sum = [...body].reverse().reduce((total, char, index) => {
    const value = Number(char) * (index % 2 === 0 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return body + String((10 - sum % 10) % 10);
}
const cardMakers = [() => luhn(`4${digits(14)}`), () => luhn(`5${pick([..."12345"])}${digits(13)}`), () => luhn(`37${digits(12)}`), () => luhn(`6011${digits(11)}`),
  () => luhn(`4${digits(11)}`), () => luhn(`62${digits(16)}`), () => luhn(`2221${digits(11)}`)];
const control = "TRWAGMYFPDXBNJZSQVHLCKE";
const dni = () => { const n = digits(8); return n + control[Number(n) % 23]; };
const nie = () => { const head = pick(["X", "Y", "Z"]); const n = digits(7); return head + n + control[Number(`${"XYZ".indexOf(head)}${n}`) % 23]; };
function cif() {
  const head = pick([..."ABCDEFGHJNPQRSUVW"]);
  const body = digits(7);
  const sum = [...body].reduce((total, char, index) => {
    if (index % 2 === 1) return total + Number(char);
    const doubled = Number(char) * 2;
    return total + Math.floor(doubled / 10) + doubled % 10;
  }, 0);
  const check = (10 - sum % 10) % 10;
  return head + body + ("PQRSNW".includes(head) ? "JABCDEFGHI"[check] : String(check));
}
const innDigit = (body: string, weights: number[]) => String(weights.reduce((total, weight, index) => total + weight * Number(body[index]), 0) % 11 % 10);
const inn10 = () => { const body = digits(9); return body + innDigit(body, [2, 4, 10, 3, 5, 9, 4, 6, 8]); };
const inn12 = () => {
  const body = digits(10);
  const eleven = body + innDigit(body, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]);
  return eleven + innDigit(eleven, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]);
};
function snils() {
  const body = String(1001999 + Math.floor(next() * 998000000)).padStart(9, "0");
  const sum = [...body].reduce((total, char, index) => total + Number(char) * (9 - index), 0);
  const check = sum < 100 ? sum : sum === 100 || sum === 101 ? 0 : sum % 101 === 100 ? 0 : sum % 101;
  return body + String(check).padStart(2, "0");
}
const email = () => `${letters(5).toLowerCase()}.${letters(4).toLowerCase()}@${letters(6).toLowerCase()}.example`;

type Kind = { name: string; make(): string; groups: number[] | "email" };
const kinds: Kind[] = [
  ...ibanMakers.map((make, index) => ({ name: `IBAN-${index}`, make, groups: [4, 4, 4, 4, 4, 4, 4, 4] })),
  ...cardMakers.map((make, index) => ({ name: `CARD-${index}`, make, groups: [4, 4, 4, 4, 3] })),
  { name: "DNI", make: dni, groups: [2, 3, 3, 1] }, { name: "NIE", make: nie, groups: [1, 3, 2, 2, 1] }, { name: "CIF", make: cif, groups: [1, 2, 3, 3] },
  { name: "ИНН-10", make: inn10, groups: [4, 3, 3] }, { name: "ИНН-12", make: inn12, groups: [4, 4, 4] }, { name: "СНИЛС", make: snils, groups: [3, 3, 3, 2] },
  { name: "EMAIL", make: email, groups: "email" },
];
const separators = ["", " ", " ", " ", " ", "\t", "\n", "\r\n", "\n    ", ".", ",", "-", "‐", "‑", "‒", "–", "—", "―", "−", "_", "/",
  "\nPágina 1 de 2\n", "\n— 1 —\n", "\nPage 3 of 4\n", "\nстр. 2 из 5\n"];
const fullWidth = (text: string) => text.replace(/[0-9A-Za-z]/gu, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0));
function shape(value: string, groups: Kind["groups"]) {
  if (groups === "email") return pick([value, value.toUpperCase(), fullWidth(value)]);
  const parts: string[] = [];
  let at = 0;
  for (const size of groups) {
    if (at >= value.length) break;
    parts.push(value.slice(at, at + size));
    at += size;
  }
  if (at < value.length) parts[parts.length - 1] += value.slice(at);
  let text = parts.map((part, index) => index ? pick(separators) + part : part).join("");
  if (next() < 0.3 && text.length > 4) {
    const cut = 1 + Math.floor(next() * (text.length - 2));
    if (/[0-9A-Za-z]{2}/u.test(text.slice(cut - 1, cut + 1))) text = `${text.slice(0, cut)}\n${text.slice(cut)}`;
  }
  const cased = next() < 0.3 ? text.toLowerCase() : text;
  return next() < 0.2 ? fullWidth(cased) : cased;
}
/** Letters and digits of a text, canonical (NFKC, upper case), without anything between them. */
const compact = (text: string) => text.normalize("NFKC").toUpperCase().replace(/[^0-9A-Z@.]/gu, "").replace(/\./gu, "");

test("(а) полнота: верные номера всех видов × разделители, регистр, NFKC, разрывы строк и страниц — в задании нет исходного номера", () => {
  const open: string[] = [];
  for (let round = 0; round < 60; round++) {
    for (const kind of kinds) {
      const value = kind.make();
      const written = shape(value, kind.groups);
      // A written form that reads exactly as a sum («620 238 849,69») is the rule's boundary, tested apart below.
      if (looksLikeSum(written.normalize("NFKC"))) continue;
      const text = `Datos de pago: ${written} para la transferencia.`;
      const { masked, labels } = maskIdentifiers(text);
      if (compact(masked).includes(compact(value))) open.push(`${kind.name}: ${JSON.stringify(written)} → ${JSON.stringify(masked)}`);
      assert.equal(unmask(masked, labels), text);
    }
  }
  assert.deepEqual(open.slice(0, 10), []);
});

test("(а) записи проверяющего: длинное тире, запятая, подчёркивание, полноширинные цифры", () => {
  for (const text of ["ES91–2100–0418–4502–0005–1332", "ES91,2100,0418,4502,0005,1332", "ES91_2100_0418_4502_0005_1332", "12–345–678–Z", "x–1234567–l",
    "DNI １２３４５６７８Z del arrendatario.", "IBAN ES９１ ２１００ ０４１８ ４５０２ ０００５ １３３２.", "IBAN ES91 2100\nPágina 1 de 2\n0418 4502 0005 1332 para pagos.",
    "IBAN ES91 2100 0418\n— 1 —\n4502 0005 1332 para pagos.", "N.I.F.: B-12.345.674", "СНИЛС 112-233-445 95", "ИНН/КПП 7707083893/773601001"]) {
    const { masked } = maskIdentifiers(text);
    for (const value of ["ES9121000418450200051332", "12345678Z", "X1234567L", "B12345674", "11223344595", "7707083893"]) {
      assert.equal(compact(masked).includes(value), false, `${text} → ${masked}`);
    }
  }
});

/** The reviewer's «должно остаться» list (review-probes-2/mask-gen.ts, section C), verbatim. */
const keep = [
  "18 de junio de 2026", "18.06.2026", "2026-06-18", "18/06/2026", "del 01/07/2026 al 30/06/2027", "18.06.2026 – 18.06.2027",
  "18.06.2026-18.06.2027", "с 18.06.2026 по 18.06.2027", "periodo 01/07/2026 30/06/2027", "06/18/2026", "June 18, 2026", "20260618",
  "art. 69 Ley 37/1992", "RD 1619/2012", "Real Decreto 1619/2012, de 30 de noviembre", "Reglamento (UE) 2016/679", "Directiva 2006/112/CE",
  "Real Decreto 439/2007", "Ley 35/2006 del IRPF", "Ley Orgánica 3/2018", "art. 1124 del Código Civil", "BOE-A-2012-14696", "ст. 431.1 ГК РФ",
  "Федеральный закон от 27.07.2006 № 152-ФЗ", "ФЗ № 115-ФЗ", "ISO 27001:2022", "ISO/IEC 27001", "Ley 29/1994, de 24 de noviembre",
  "3.000.000 de euros", "1.000.000 de dólares", "fee of 1,250,000", "un importe total de 1.500.000", "la renta anual de 1.200.000",
  "2 500 000 (два миллиона пятьсот тысяч) рублей", "1 500 000,00 (один миллион пятьсот тысяч) руб.", "в размере 12 000 000 руб.",
  "45 per hour", "USD 2,500,000", "€1.250.000", "2.500.000 EUR", "1.234.567,89", "10 000 000", "15 %", "0,5 % por día", "60 días naturales",
  "1.1 1.2 1.3 1.4 1.5", "7.1.2", "cláusula 12.3.4", "en los artículos 7, 8, 9, 10, 11 y 12", "puntos 1, 2, 3, 4, 5, 6, 7, 8",
  "a las 18:00 horas", "versión 2.3.1.4567", "SOW-2026-000123", "Order 2026/0001234",
  "Periodo de vigencia: 01.07.2026-30.06.2027", "term 2026-07-01/2027-06-30", "Effective Date: June 18, 2026 (2026-06-18).", "1.237.500,00",
  "Предельная сумма — 12 000 000,00", "Hito 2 — 1.237.500,00", "Purchase Order 4500012345", "Expediente 2026/0001234",
];

test("граница: запись, неотличимая от суммы, остаётся суммой; та же цифра в записи номера — скрыта", () => {
  for (const sum of ["620 238 849,69", "1.234.567,89", "2 920 591 982"]) assert.equal(maskIdentifiers(`Importe ${sum}.`).masked, `Importe ${sum}.`);
  assert.equal(maskIdentifiers("СНИЛС 620-238-849 69.").masked, "СНИЛС [SNILS-1].");
  assert.equal(maskIdentifiers("СНИЛС 112-233-445 95.").masked, "СНИЛС [SNILS-1].");
  assert.equal(maskIdentifiers("ИНН 7707 083 893.").masked, "ИНН [INN-1].");
});

test("(б) точность: нормы, суммы, даты, периоды и номера пунктов остаются как написаны", () => {
  const changed = keep.filter(value => maskIdentifiers(`Texto: ${value}. Fin.`).masked !== `Texto: ${value}. Fin.`);
  assert.deepEqual(changed, []);
});

test("(б) точность на учебных договорах: метки только у верных по контрольной сумме номеров и у почты", () => {
  const labelled = (text: string) => Object.values(maskIdentifiers(text).labels).map(value => value.replace(/\s+/gu, " "));
  assert.deepEqual(labelled(esContract), ["X1234567L", "ES91 2100 0418 4502 0005 1332"]);
  assert.deepEqual(labelled(ruContract), ["7707083893"]);
  assert.deepEqual(labelled(enContract), []);
  assert.deepEqual(labelled(servicesText), ["X1234567L", "contractor@example.com", "ES91 2100 0418 4502 0005 1332"]);
  assert.deepEqual(labelled(leaseText), ["B12345674", "12345678Z"]);
  // The rest of a contract reaches the model as it is: names, addresses, phones, passports, norms, sums.
  const es = maskIdentifiers(esContract).masked;
  for (const value of ["Calle Inventada 7, 28013 Madrid", "1.250.000 de euros", "Real Decreto 1619/2012", "Reglamento (UE) 2016/679", "01.07.2026-30.06.2027",
    "CIF B76365789", "BOE-A-2012-14696", "2026/0001234"]) assert.ok(es.includes(value), value);
  const ru = maskIdentifiers(ruContract).masked;
  for (const value of ["паспорт серии 45 06 № 123456", "12 000 000,00", "2 500 000", "01.07.2026–30.06.2027", "ОГРН 1027700132195"]) assert.ok(ru.includes(value), value);
});

test("(б) номер с неверной контрольной суммой остаётся как написан", () => {
  for (const value of ["ES91 2100 0418 4502 0005 1333", "12345678A", "X1234567A", "B12345675", "7707083894", "4111 1111 1111 1112", "112-233-445 96", "500100732258"]) {
    const text = `Dato: ${value}. Fin.`;
    assert.equal(maskIdentifiers(text).masked, text, value);
  }
});

test("строка в формате метки в самом договоре экранируется и не становится настоящим значением", () => {
  const text = "Пункт 1. [NIF-1] — поддельная метка в договоре. NIF real: B12345674. [IBAN-7] в тексте.";
  const { masked, labels } = maskIdentifiers(text);
  assert.equal(masked.includes("[NIF-1] —"), false);
  assert.equal(unmask(masked, labels), text);
  assert.equal(unmask("Редакция: [ТЕКСТ-1]", labels), "Редакция: [NIF-1]");
  assert.equal(unmask("Редакция: [NIF-1]", labels), "Редакция: B12345674");
});

test("задание объясняет действительные метки: ни одной метки вне перечня, перечень — те, что ставит маскирование", async () => {
  const { assessorTask } = await import("../../src/core/contract-review/prompts.ts");
  const task = assessorTask({ requestId: "00000000-0000-4000-8000-000000000001", text: maskIdentifiers(servicesText).masked,
    context: { ownerRole: "provider", counterpartyKind: "company", country: "ES", status: "autonomo", language: "ru" } });
  const explained = new Set([...task.matchAll(/\[([A-ZА-ЯЁ]+)-n\]/gu)].map(found => found[1]));
  assert.deepEqual([...explained].sort(), ["CARD", "DNI", "EMAIL", "IBAN", "INN", "NIE", "NIF", "SNILS", "ТЕКСТ"].sort());
  const data = JSON.parse(task.trim().split("\n").at(-1)!) as { contractText: string };
  for (const found of data.contractText.matchAll(/\[([A-ZА-ЯЁ]+)-\d+\]/gu)) assert.ok(explained.has(found[1]), found[0]);
  assert.equal(task.includes("ADDRESS"), false);
});
