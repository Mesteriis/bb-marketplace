// Masking after review 3 of L1 — the coordinator's final narrowing: Ledger hides from the model ONLY bank accounts IBAN
// (ISO country list, the country's length, mod 97) and e-mail addresses. Everything else — names, addresses, phones,
// passports, tax and company numbers, cards, norms, sums — reaches the model as written. Both directions are properties:
//   (a) completeness — valid IBANs of many countries × every separator (« - », all dashes, line breaks, a page's header or
//       footer between groups), case, NFKC forms, Cyrillic look-alike letters, prefixes («N.º», «№», «IBAN:», «ES-»), and
//       e-mail addresses written with line breaks never reach the task;
//   (b) precision — the reviewer's literals, three training contracts and generated numbers that pass AND fail the former
//       checksums (DNI, NIE, CIF, ИНН, СНИЛС, cards) give not one label.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskIdentifiers, unmask } from "../../src/core/contract-review/masking.ts";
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

/** IBAN check digits by ISO 13616 (98 − mod 97 of BBAN + country + 00) — the test's own implementation. */
function iban(country: string, bban: string) {
  const numeric = `${bban}${country}00`.replace(/[A-Z]/gu, char => String(char.charCodeAt(0) - 55));
  const mod = [...numeric].reduce((rest, char) => (rest * 10 + Number(char)) % 97, 0);
  return `${country}${String(98 - mod).padStart(2, "0")}${bban}`;
}
const ibanMakers: (() => string)[] = [
  () => iban("ES", digits(20)), () => iban("DE", digits(18)), () => iban("FR", digits(10) + letters(1) + digits(12)),
  () => iban("GB", letters(4) + digits(14)), () => iban("IT", letters(1) + digits(22)), () => iban("NL", letters(4) + digits(10)),
  () => iban("PT", digits(21)), () => iban("BE", digits(12)), () => iban("CH", digits(17)), () => iban("NO", digits(11)),
  () => iban("MT", letters(4) + digits(5) + digits(18)), () => iban("UA", digits(25)), () => iban("PL", digits(24)),
];
const cyrillic: Record<string, string> = { A: "А", B: "В", C: "С", E: "Е", H: "Н", K: "К", M: "М", O: "О", P: "Р", T: "Т", X: "Х", Y: "У", S: "Ѕ", I: "І", J: "Ј" };
const lookAlike = (text: string) => text.replace(/[A-Z]/gu, char => cyrillic[char] ?? char);
const fullWidth = (text: string) => text.replace(/[0-9A-Za-z]/gu, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0));

const separators = [" ", " ", " ", " ", " ", "\t", "\n", "\r\n", "\n    ", "  ", ".", ",", "-", "‐", "‑", "‒", "–", "—", "―", "−", "_", "/",
  " - ", " – ", " — ", "\nPágina 1 de 2\n", "\nPage 3 of 4\n", "\nстр. 2 из 5\n", "\nACME S.L. · Página 2 de 5\n"];
const prefixes = ["", "IBAN ", "IBAN: ", "IBAN:", "N.º", "N.º ", "nº", "№ ", "№", "ES-", "Cuenta ", "(", "Anexo 2 "];
const groupsOf = (value: string) => value.match(/.{1,4}/gu)!;
function writeIban(value: string) {
  // Case, look-alikes and full width change the number's groups, never a page's footer between them.
  const lower = next() < 0.3;
  const look = next() < 0.2;
  const wide = next() < 0.15;
  const groups = groupsOf(value).map(group => {
    let text = lower ? group.toLowerCase() : group;
    if (look) text = lookAlike(text.toUpperCase());
    return wide ? fullWidth(text) : text;
  });
  return pick(prefixes) + groups.map((group, index) => index ? pick(separators) + group : group).join("");
}
/** Letters and digits of a text, canonical (NFKC, Cyrillic look-alikes as Latin, upper case), nothing between them. */
const compact = (text: string) => text.normalize("NFKC").toUpperCase().replace(/[АВСЕНКМОРТХУЅІЈ]/gu,
  char => Object.entries(cyrillic).find(([, value]) => value === char)![0]).replace(/[^0-9A-Z]/gu, "");

test("(а) полнота IBAN: страны × разделители (« - », тире, переносы, колонтитулы) × регистр × NFKC × двойники × префиксы", () => {
  const open: string[] = [];
  for (let round = 0; round < 80; round++) {
    for (const make of ibanMakers) {
      const value = make();
      const written = writeIban(value);
      const text = `Datos de pago: ${written} para la transferencia.`;
      const { masked, labels } = maskIdentifiers(text);
      if (compact(masked).includes(compact(value)) || compact(masked).includes(value.slice(4, 14))) open.push(`${JSON.stringify(written)} → ${JSON.stringify(masked)}`);
      assert.equal(unmask(masked, labels), text);
      assert.deepEqual(Object.keys(labels), ["[IBAN-1]"], written);
    }
  }
  assert.deepEqual(open.slice(0, 10), []);
});

test("(а) записи проверяющего: двойники «ЕS91», « - », колонтитул «2» и «ACME S.L. · Página 2 de 5», префиксы", () => {
  const cases = [
    "IBAN ЕS91 2100 0418 4502 0005 1332.", "ЕЅ91 2100 0418 4502 0005 1332", "ES91 - 2100 - 0418 - 4502 - 0005 - 1332",
    "ES91 2100\nACME S.L. · Página 2 de 5\n0418 4502 0005 1332", "N.ºES9121000418450200051332",
    "№ ES91 2100 0418 4502 0005 1332", "IBAN:ES9121000418450200051332", "ES-ES91 2100 0418 4502 0005 1332", "es91 2100 0418 4502 0005 1332",
    "IBAN ES９１ ２１００ ０４１８ ４５０２ ０００５ １３３２.", "ES91–2100–0418–4502–0005–1332", "IBAN/Número\nES91\n2100\n0418\n4502\n0005\n1332\nFin",
  ];
  for (const text of cases) {
    const { masked, labels } = maskIdentifiers(text);
    assert.equal(compact(masked).includes("ES9121000418450200051332"), false, `${text} → ${masked}`);
    assert.equal(compact(masked).includes("21000418"), false, `${text} → ${masked}`);
    assert.equal(unmask(masked, labels), text);
  }
  // A prefix keeps its letters: the label takes the IBAN only.
  assert.equal(maskIdentifiers("N.ºES9121000418450200051332").masked, "N.º[IBAN-1]");
  assert.equal(maskIdentifiers("ES-ES91 2100 0418 4502 0005 1332").masked, "ES-[IBAN-1]");
  assert.equal(maskIdentifiers("IBAN:ES9121000418450200051332.").masked, "IBAN:[IBAN-1].");
  // A Portuguese IBAN by table cells ends with a one-digit group: a lone digit line is not taken for a page number.
  const pt = iban("PT", "0002012312345678905" + "15").slice(0, 25);
  const cells = `IBAN\n${groupsOf(pt).join("\n")}\nFim`;
  assert.equal(compact(maskIdentifiers(cells).masked).includes(compact(pt)), false, cells);
});

test("(а) полнота почты: регистр, полноширинные, перенос после «@» и внутри адреса, mailto, [at], кириллический домен", () => {
  const open: string[] = [];
  for (let round = 0; round < 60; round++) {
    const value = `${pick(["ana.perez", "ivan_petrov", "j.doe+contract", "contabilidad"])}${Math.floor(next() * 100)}@${pick(["ejemplo.es", "mail.example.com", "corp-mail.co.uk"])}`;
    const domainCut = value.indexOf(".", value.indexOf("@"));
    for (const written of [value, value.toUpperCase(), fullWidth(value), value.replace("@", "@\n"), value.replace("@", "\n@"),
      `${value.slice(0, domainCut)}\n${value.slice(domainCut)}`, `${value.slice(0, domainCut + 1)}\n${value.slice(domainCut + 1)}`,
      `${value.slice(0, value.indexOf("@") + 3)}\n${value.slice(value.indexOf("@") + 3)}`, `<mailto:${value}>`]) {
      const text = `Correo de la parte: ${written}. Fin de la cláusula.`;
      const { masked, labels } = maskIdentifiers(text);
      const local = value.slice(0, value.indexOf("@")).toUpperCase();
      if (masked.normalize("NFKC").toUpperCase().replace(/\s/gu, "").includes(local)) open.push(`${JSON.stringify(written)} → ${JSON.stringify(masked)}`);
      assert.equal(unmask(masked, labels), text);
      assert.match(masked, /Correo de la parte: (?:<mailto:)?\[EMAIL-1\]>?\. Fin de la cláusula\./u, written);
    }
  }
  assert.deepEqual(open.slice(0, 10), []);
  assert.equal(maskIdentifiers("почта: ivan@пример.рф").masked, "почта: [EMAIL-1]");
  assert.equal(maskIdentifiers("correo: ana [at] ejemplo.es").masked, "correo: [EMAIL-1]");
  // A line break after the address does not take the next line's word.
  assert.equal(maskIdentifiers("Email: ana@ejemplo.es\nFin del anexo").masked, "Email: [EMAIL-1]\nFin del anexo");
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
/** Review 3's new literals: phones, a passport, company numbers, order and policy numbers, a norm, a sum before «y». */
const keep3 = [
  "тел. 8 (495) 123-45-67", "тел. 495 123-45-67", "тел. +7 912 345 67 89", "тел. 89123456789", "Phone: 415-555-2671", "Phone: +1 415 555 2671",
  "Tel. +34 600 123 456", "Tel. 0034 600123456", "паспорт 45 06 123456", "паспорт серии 29 23 № 900685", "ОКПО 0123456789", "ОКПО 12345678",
  "ОГРН 1027700132195", "ОГРН 5077746887312", "ОГРНИП 304500116000157", "Purchase Order 4500012346", "Póliza n.º 0123456789", "Pedido n.º 2026-000451",
  "Referencia BOE-A-2026-4461", "importe de 78618537 y gastos", "КБК 18210102010011000110", "ИНН 7707083893", "КПП 773601001", "БИК 044525225",
  "р/с 40702810900000012345", "к/с 30101810400000000225", "NIE X1234567L", "DNI 12345678Z", "CIF B12345674", "NIF B-12.345.674", "СНИЛС 112-233-445 95",
  "4111 1111 1111 1111", "EIN 12-3456789", "SSN 123-45-6789",
];

test("(б) точность: корпус проверяющего «должно остаться» и новые литералы проверки 3 — ни одной метки", () => {
  const changed = [...keep, ...keep3].filter(value => maskIdentifiers(`Texto: ${value}. Fin.`).masked !== `Texto: ${value}. Fin.`);
  assert.deepEqual(changed, []);
});

// Generators of numbers that PASS the former checksums (the test's own implementations) and of random ones that fail them:
// neither gets a label now — the precision does not rest on a lucky literal.
function luhn(body: string) {
  const sum = [...body].reverse().reduce((total, char, index) => {
    const value = Number(char) * (index % 2 === 0 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return body + String((10 - sum % 10) % 10);
}
const control = "TRWAGMYFPDXBNJZSQVHLCKE";
const innDigit = (body: string, weights: number[]) => String(weights.reduce((total, weight, index) => total + weight * Number(body[index]), 0) % 11 % 10);
function cif() {
  const head = pick([..."ABEHPQRSNW"]);
  const body = digits(7);
  const sum = [...body].reduce((total, char, index) => {
    if (index % 2 === 1) return total + Number(char);
    const doubled = Number(char) * 2;
    return total + Math.floor(doubled / 10) + doubled % 10;
  }, 0);
  const check = (10 - sum % 10) % 10;
  return head + body + ("PQRSNW".includes(head) ? "JABCDEFGHI"[check] : String(check));
}
function snils() {
  const body = String(1001999 + Math.floor(next() * 998000000)).padStart(9, "0");
  const sum = [...body].reduce((total, char, index) => total + Number(char) * (9 - index), 0);
  const check = sum < 100 ? sum : sum % 101 === 100 ? 0 : sum % 101;
  return `${body.slice(0, 3)}-${body.slice(3, 6)}-${body.slice(6, 9)} ${String(check === 100 ? 0 : check).padStart(2, "0")}`;
}
const formerValid: [string, () => string][] = [
  ["DNI", () => { const n = digits(8); return `DNI ${n}${control[Number(n) % 23]}`; }],
  ["NIE", () => { const p = Math.floor(next() * 3); const n = digits(7); return `NIE ${"XYZ"[p]}${n}${control[Number(`${p}${n}`) % 23]}`; }],
  ["CIF", () => `CIF ${cif()}`],
  ["ИНН-10", () => { const b = digits(9); return `ИНН ${b}${innDigit(b, [2, 4, 10, 3, 5, 9, 4, 6, 8])}`; }],
  ["ИНН-12", () => { const b = digits(10); const e = b + innDigit(b, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]); return `ИНН ${e}${innDigit(e, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8])}`; }],
  ["СНИЛС", () => `СНИЛС ${snils()}`],
  ["карта", () => `tarjeta ${luhn(`4${digits(14)}`).match(/.{1,4}/gu)!.join(" ")}`],
];
const plain: [string, () => string][] = [
  ["телефон РФ", () => `тел. 8 (${digits(3)}) ${digits(3)}-${digits(2)}-${digits(2)}`], ["телефон +7", () => `тел. +7 9${digits(2)} ${digits(3)} ${digits(2)} ${digits(2)}`],
  ["телефон US", () => `Phone: ${2 + Math.floor(next() * 8)}${digits(2)}-${digits(3)}-${digits(4)}`], ["телефон ES", () => `Tel. +34 6${digits(2)} ${digits(3)} ${digits(3)}`],
  ["паспорт РФ", () => `паспорт ${digits(2)} ${digits(2)} ${digits(6)}`], ["ОГРН", () => `ОГРН 5${digits(12)}`], ["ОГРНИП", () => `ОГРНИП 3${digits(14)}`],
  ["ОКПО", () => `ОКПО ${digits(10)}`], ["заказ", () => `Purchase Order ${digits(10)}`], ["póliza", () => `Póliza n.º ${digits(10)}`],
  ["BOE", () => `Referencia BOE-A-2026-${1000 + Math.floor(next() * 9000)}`], ["сумма и «y»", () => `importe de ${1 + Math.floor(next() * 9)}${digits(7)} y gastos`],
  ["10 цифр", () => digits(10)], ["12 цифр", () => digits(12)], ["16 цифр", () => digits(16)], ["8 цифр и буква", () => digits(8) + letters(1)],
  // IBAN-shaped strings with a wrong check or a wrong length for the country.
  ["IBAN неверная контрольная", () => { const v = iban("ES", digits(20)); return v.slice(0, 2) + String((Number(v.slice(2, 4)) + 1) % 100).padStart(2, "0") + v.slice(4); }],
  ["IBAN неверная длина", () => iban("ES", digits(19))],
];

test("(б) точность на сгенерированных номерах: проходящие и не проходящие прежние контрольные суммы — ни одной метки", () => {
  const labelled: string[] = [];
  for (const [name, make] of [...formerValid, ...plain]) {
    for (let round = 0; round < 300; round++) {
      const text = make();
      const { masked } = maskIdentifiers(`Dato: ${text}. Fin.`);
      if (masked !== `Dato: ${text}. Fin.`) labelled.push(`${name}: ${text} → ${masked}`);
    }
  }
  assert.deepEqual(labelled.slice(0, 10), []);
});

test("(б) точность на учебных договорах: метки только у IBAN и почты", () => {
  const labelled = (text: string) => Object.values(maskIdentifiers(text).labels).map(value => value.replace(/\s+/gu, " "));
  assert.deepEqual(labelled(esContract), ["ES91 2100 0418 4502 0005 1332"]);
  assert.deepEqual(labelled(ruContract), []);
  assert.deepEqual(labelled(enContract), []);
  assert.deepEqual(labelled(servicesText), ["contractor@example.com", "ES91 2100 0418 4502 0005 1332"]);
  assert.deepEqual(labelled(leaseText), []);
  const es = maskIdentifiers(esContract).masked;
  for (const value of ["Calle Inventada 7, 28013 Madrid", "1.250.000 de euros", "Real Decreto 1619/2012", "Reglamento (UE) 2016/679", "01.07.2026-30.06.2027",
    "CIF B76365789", "NIE X1234567L", "BOE-A-2012-14696", "2026/0001234"]) assert.ok(es.includes(value), value);
  const ru = maskIdentifiers(ruContract).masked;
  for (const value of ["ИНН 7707083893", "паспорт серии 45 06 № 123456", "12 000 000,00", "2 500 000", "01.07.2026–30.06.2027", "ОГРН 1027700132195"]) {
    assert.ok(ru.includes(value), value);
  }
});

test("строка в формате метки в самом договоре экранируется и не становится настоящим значением", () => {
  const text = "Пункт 1. [IBAN-1] — поддельная метка в договоре. Cuenta: ES91 2100 0418 4502 0005 1332. [NIF-7] в тексте.";
  const { masked, labels } = maskIdentifiers(text);
  assert.equal(masked.includes("[IBAN-1] —"), false);
  assert.equal(unmask(masked, labels), text);
  assert.equal(unmask("Редакция: [ТЕКСТ-1]", labels), "Редакция: [IBAN-1]");
  assert.equal(unmask("Редакция: [IBAN-1]", labels), "Редакция: ES91 2100 0418 4502 0005 1332");
  // Labels of older versions (stored with them) still go back.
  assert.equal(unmask("Сторона [NIE-1]", { "[NIE-1]": "X1234567L" }), "Сторона X1234567L");
});

test("проверка 4: выключенное скрытие — распознавание не запускается, текст уходит как есть, меток нет вовсе", () => {
  const text = "Cuenta ES91 2100 0418 4502 0005 1332, correo ana@ejemplo.es, [IBAN-1].";
  assert.deepEqual(maskIdentifiers(text, { hide: false }), { masked: text, labels: {} });
});

test("задание объясняет действительные метки: только IBAN, почта и экранированная строка", async () => {
  const { assessorTask } = await import("../../src/core/contract-review/prompts.ts");
  const task = assessorTask({ requestId: "00000000-0000-4000-8000-000000000001", text: maskIdentifiers(servicesText).masked, hidden: true,
    context: { ownerRole: "provider", counterpartyKind: "company", country: "ES", status: "autonomo", language: "ru" } });
  const explained = new Set([...task.matchAll(/\[([A-ZА-ЯЁ]+)-n\]/gu)].map(found => found[1]));
  assert.deepEqual([...explained].sort(), ["EMAIL", "IBAN", "ТЕКСТ"].sort());
  const data = JSON.parse(task.trim().split("\n").at(-1)!) as { contractText: string };
  for (const found of data.contractText.matchAll(/\[([A-ZА-ЯЁ]+)-\d+\]/gu)) assert.ok(explained.has(found[1]), found[0]);
});

test("почта в конце предложения перед переносом не забирает слово следующей строки", () => {
  assert.equal(maskIdentifiers("Correo: ana@ejemplo.es.\nFin del anexo.").masked, "Correo: [EMAIL-1].\nFin del anexo.");
  assert.equal(maskIdentifiers("Correo: ana@ejemplo.\nes, para avisos.").masked, "Correo: [EMAIL-1], para avisos.");
});

// Review 4: a code «CCdd» followed by a column of numbers (a PDF or DOCX table, a cell per line) is no IBAN, and the search
// is linear — the reviewer's generator (fp-columns.ts) and timing (perf2.ts), verbatim.
test("проверка 4: «AT20/ES21/DE44/NL18 + столбец чисел» — ни одной ложной метки IBAN", () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const labelled: string[] = [];
  const run = (head: string, n: number, cell: () => string, trials: number) => {
    for (let k = 0; k < trials; k++) {
      const text = `ANEXO I. Equipos\nModelo\nUds.\n${head}\n` + Array.from({ length: n }, cell).join("\n") + "\nTotal unidades según pedido.";
      const { labels } = maskIdentifiers(text, { hide: true });
      if (Object.keys(labels).some(label => label.startsWith("[IBAN"))) labelled.push(JSON.stringify(labels));
    }
  };
  run("Router AT20", 20, () => String(1 + Math.floor(rnd() * 9)), 200);
  run("Ref. ES21", 30, () => String(1 + Math.floor(rnd() * 9)), 100);
  run("Serie DE44", 15, () => String(10 + Math.floor(rnd() * 90)), 200);
  run("Lote NL18", 12, () => String(1 + Math.floor(rnd() * 20)), 200);
  assert.deepEqual(labelled.slice(0, 5), []);
});

test("проверка 4: «ES12 + столбец «1»» на 200 строк — меньше 100 мс при включённом и выключенном скрытии", () => {
  for (const kind of ["one", "rows", "spread"] as const) {
    const column = Array.from({ length: 200 }, (_, i) => kind === "one" ? "1" : kind === "rows" ? String(i + 1) : String(100 + (i * 37) % 900)).join("\n");
    const text = `Cuenta ES12\n${column}\nFin del anexo.`;
    for (const hide of [true, false]) {
      const started = performance.now();
      maskIdentifiers(text, { hide });
      assert.ok(performance.now() - started < 100, `${kind} hide=${hide}: ${(performance.now() - started).toFixed(0)} ms`);
    }
  }
  // Ten thousand lines of a column stay linear too.
  const big = `Cuenta ES12\n${Array.from({ length: 10_000 }, () => "1").join("\n")}\nFin.`;
  const started = performance.now();
  maskIdentifiers(big, { hide: true });
  assert.ok(performance.now() - started < 1000, `${(performance.now() - started).toFixed(0)} ms`);
});

test("проверка 4: голый номер страницы пропускается только на границе страницы PDF; «Página N de M» — везде", () => {
  // Lines: 0 «Cuenta ES91 2100», 1 «2» (the footer, last line of page 1), 2 «0418 …» (page 2).
  const text = "Cuenta ES91 2100\n2\n0418 4502 0005 1332 fin.";
  assert.equal(maskIdentifiers(text, { hide: true, pageStarts: [2] }).masked, "Cuenta [IBAN-1] fin.");
  assert.equal(maskIdentifiers("Cuenta ES91 2100\n— 2 —\n0418 4502 0005 1332 fin.", { hide: true, pageStarts: [1] }).masked, "Cuenta [IBAN-1] fin.");
  // The same bare number inside a page is text, not a footer.
  assert.equal(maskIdentifiers(text, { hide: true }).masked, text);
  assert.equal(maskIdentifiers(text, { hide: true, pageStarts: [5] }).masked, text);
  for (const footer of ["Página 2 de 5", "Page 3 of 9", "ACME S.L. · Página 2 de 5", "стр. 2 из 5"]) {
    assert.equal(maskIdentifiers(`Cuenta ES91 2100\n${footer}\n0418 4502 0005 1332 fin.`, { hide: true }).masked, "Cuenta [IBAN-1] fin.", footer);
  }
  // A header and a footer between two pages.
  assert.equal(maskIdentifiers("Cuenta ES91 2100 0418\n7\nACME S.L. · Página 8 de 9\n4502 0005 1332 fin.", { hide: true, pageStarts: [2] }).masked, "Cuenta [IBAN-1] fin.");
});

test("проверка 4: экранируются только метки Ledger; почта с punycode-доменом; «(at)» без «@» — не почта", () => {
  for (const text of ["Según [RD-1619] y [ISO-9001], ver [ANEXO-1].", "Payment (at) sight.Delivery in 30 days."]) {
    assert.deepEqual(maskIdentifiers(text, { hide: true }), { masked: text, labels: {} }, text);
  }
  assert.equal(maskIdentifiers("Texto [IBAN-7] y [NIF-2].", { hide: true }).masked, "Texto [ТЕКСТ-1] y [ТЕКСТ-2].");
  assert.equal(maskIdentifiers("почта: ivan@xn--e1afmkfd.xn--p1ai.", { hide: true }).masked, "почта: [EMAIL-1].");
  assert.equal(maskIdentifiers("почта: ivan@пример.рф", { hide: true }).masked, "почта: [EMAIL-1]");
});

test("проверка 4: при выключенном скрытии задания не говорят модели о метках; текст договора — как есть", async () => {
  const { assessorTask, reviewerTask } = await import("../../src/core/contract-review/prompts.ts");
  const text = maskIdentifiers(servicesText, { hide: false }).masked;
  const task = assessorTask({ requestId: "00000000-0000-4000-8000-000000000001", text, hidden: false,
    context: { ownerRole: "provider", counterpartyKind: "company", country: "ES", status: "autonomo", language: "ru" } });
  const review = reviewerTask({ requestId: "00000000-0000-4000-8000-000000000002", text, hidden: false,
    assessment: { summary: "x", parties: { items: [], law: null, court: null }, terms: [], risks: [], missing: [], disagreements: [],
      questions: { counterparty: [], advisor: [] }, norms: [] } as never });
  for (const prompt of [task, review]) {
    assert.equal(/метк/iu.test(prompt.split("\n").slice(0, -1).join("\n")), false);
    assert.equal(/\[(?:IBAN|EMAIL|ТЕКСТ)-n\]/u.test(prompt), false);
    assert.ok(prompt.includes("ES91 2100 0418 4502 0005 1332") && prompt.includes("contractor@example.com"));
  }
});
