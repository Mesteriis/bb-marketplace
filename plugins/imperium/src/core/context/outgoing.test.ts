// P7-08d (5), (6): подготовка исходящего текста и записи диагностики: скан → ссылка → маскирование, сходимость.
import { describe, expect, it, vi } from "vitest";
import { expectLinearGrowth, filled, HANG_MS } from "../../../tests/support/p7-growth.ts";
import { converge, prepareRecord, prepareText } from "./outgoing.ts";
import { redactRecord } from "./sensitive/redact.ts";

const V = "zq9" + "wertzLong";
const ENTRIES = [{ ref: "k1", value: V }];
const R = "credential_ref:k1";
const GH = "gh" + "p_" + "0123456789abcdefghijklmnopqrstuvwxyz";

const text = (value: string, entries = ENTRIES) => prepareText(value, entries);

describe("P7-08d (5): текст", () => {
  it.each([
    "set token to x and password policy",
    "password=abc123 secret: hunter2 token: deadbeef",
    "готовая ссылка credential_ref:k1 остаётся",
  ])("без находок и известных значений побайтно прежний: %j", (value) => {
    expect(text(value)).toEqual({ ok: true, text: value });
  });

  it.each([
    [`use ${V} now`, `use ${R} now`],
    [`password=${V}`, `password=${R}`],
    [`{"token":"${V}"}`, `{"token":"${R}"}`],
    [`token ${GH} end`, "token [redacted] end"],
  ])("известное значение — ссылка, токен по форме — отметка: %j", (input, expected) => {
    expect(text(input)).toEqual({ ok: true, text: expected });
    expect(text(expected)).toEqual({ ok: true, text: expected });
  });
});

describe("P7-08d (5): запись диагностики", () => {
  const record = (value: unknown) => prepareRecord(value, ENTRIES);

  it("готовая ссылка под чувствительным именем остаётся, значение — отметкой", () => {
    const out = record({ token: "credential_ref:mcp_token", password: "abc" });
    expect(out).toEqual({ token: "credential_ref:mcp_token", password: "[redacted]" });
    expect(record(out)).toEqual(out);
  });

  it.each([
    [{ password: V }, { password: R }],
    [{ note: `value ${V}` }, { note: `value ${R}` }],
    [{ list: ["a", V] }, { list: ["a", R] }],
    [{ name: "x-api-key", value: V }, { name: "x-api-key", value: R }],
    [`sent Bearer ${V}`, `sent Bearer ${R}`],
  ])("известное значение — ссылка: %j", (input, expected) => {
    const out = record(input);
    expect(out).toEqual(expected);
    expect(record(out)).toEqual(expected);
  });

  it("имя поля вымарывается после ссылок; токен по форме — отметкой", () => {
    expect(record({ api_key: "plain-value", log: `got ${GH}`, count: 3 })).toEqual({ api_key: "[redacted]", log: "got [redacted]", count: 3 });
  });
});

describe("P7-08d (6): сходимость не больше четырёх применений", () => {
  const LITERAL = 'password="ab"tailPart8 end';

  it("склейка после кавычек: три применения, результат — последнего", () => {
    expect(converge((v: string) => redactRecord(v, []) as string, LITERAL)).toEqual({ ok: true, value: 'password="[redacted]', applications: 3 });
    expect(prepareRecord(LITERAL, [])).toBe('password="[redacted]');
  });

  it("шаг-тождество — одно применение", () => {
    expect(converge((v: string) => v, "abc")).toEqual({ ok: true, value: "abc", applications: 1 });
  });

  it.each([[1, 2], [2, 3], [3, 4]])("сходится после %i изменений за %i применения", (changes, applications) => {
    expect(converge((n: number) => Math.min(n + 1, changes), 0)).toEqual({ ok: true, value: changes, applications });
  });

  it("удлиняющий шаг: четыре применения и отказ", () => {
    const step = vi.fn((v: string) => `${v}+`);
    expect(converge(step, "x")).toEqual({ ok: false });
    expect(step).toHaveBeenCalledTimes(4);
  });

  // Искусственный шаг в самой подготовке: значение, каждый раз дающее новую находку.
  it("текст не сошёлся — unstable_text без текста; запись — отметка целиком", () => {
    let n = 0;
    const entries = [{ ref: "k1", get value() { return `grow${(n += 1)}`; } }];
    const growing = Array.from({ length: 40 }, (_v, i) => `grow${i + 1}`).join(" ");
    expect(prepareText(growing, entries)).toEqual({ ok: false, code: "unstable_text" });
    n = 0;
    expect(prepareRecord(growing, entries)).toBe("[redacted]");
  });

  it("сбой очистки — отказ, а не исходный текст", () => {
    const broken = [{ ref: "k1", value: 42 as unknown as string }];
    expect(prepareText(`a ${V}`, broken)).toEqual({ ok: false, code: "unstable_text" });
    expect(prepareRecord({ a: V }, broken)).toBe("[redacted]");
    // Сбой вне обхода записи: сам список значений не читается.
    const unreadable = { map: () => { throw new Error("сбой"); } } as unknown as typeof ENTRIES;
    expect(prepareRecord({ a: V }, unreadable)).toBe("[redacted]");
    expect(prepareText(`a ${V}`, unreadable)).toEqual({ ok: false, code: "unstable_text" });
  });
});

// ── T1323-r1: известное значение — часть большего секрета; остаток опасного диапазона скрыт. ──
describe("P7-08d r1: известное значение внутри большего секрета", () => {
  const A = "zq9" + "alpha";
  const B = "zq9" + "bravo";
  const OUTER = `aa${A}bb`;
  const entries = [{ ref: "k1", value: A }, { ref: "k2", value: B }];
  const nested = [{ ref: "k1", value: A }, { ref: "k3", value: OUTER }];
  const [K1, K2, K3, M] = ["credential_ref:k1", "credential_ref:k2", "credential_ref:k3", "[redacted]"];
  const TAIL = "hunter2";

  it.each([
    ["в начале", entries, `${A}${TAIL}`, `${K1}${M}`],
    ["в начале, хвост через дефис", entries, `${A}-${TAIL}`, `${K1}${M}`],
    ["в начале, хвост заглавными", entries, `${A}${TAIL.toUpperCase()}`, `${K1}${M}`],
    ["в середине", entries, `pre${A}${TAIL}`, `${M}${K1}${M}`],
    ["в конце", entries, `${TAIL}${A}`, `${M}${K1}`],
    ["два подряд", entries, `${A}${B}`, `${K1}${K2}`],
    ["два подряд и хвост", entries, `${A}${B}${TAIL}`, `${K1}${K2}${M}`],
    ["два с промежутком", entries, `${A}${TAIL}${B}`, `${K1}${M}${K2}`],
    ["вложенные", nested, `x${OUTER}y`, `${M}${K3}${M}`],
  ])("под чувствительным именем — %s", (_name, list, secret, expected) => {
    const out = prepareRecord({ password: secret }, list);
    expect(out).toEqual({ password: expected });
    expect(prepareRecord(out, list)).toEqual(out);
  });

  const S = `${A}${TAIL}`;
  it.each([
    ["строка присваивания", { log: `password=${S} ok` }],
    ["JSON в строке", { log: `{"password":"${S}"}` }],
    ["заголовок", { log: `Authorization: Bearer ${S}abc` }],
    ["argv", { argv: ["--password", S] }],
    ["argv, имя и пароль", { argv: ["-u", `bob:${S}`] }],
    ["список заголовков", { headers: [["x-api-key", S]] }],
    ["пара имя — значение", { name: "x-api-key", value: S }],
    ["userinfo", { a: `https://u:${S}@h.example/x` }],
    ["вебхук под именем", { webhook_url: S }],
    ["вебхук через пробелы", { log: `webhook url: ${S}` }],
    ["netrc", { log: `machine a.b login u password ${S}` }],
    ["aws configure set", { log: `aws configure set aws_secret_access_key ${S}` }],
    ["слова пароля через пробел", { log: `password=correct ${S} horse` }],
    ["строка целиком", `password=${S}`],
  ])("%s: хвост скрыт, ссылка на месте значения", (_name, input) => {
    const out = JSON.stringify(prepareRecord(input, entries));
    expect(out).not.toContain(TAIL);
    expect(out).not.toContain("zq9");
    expect(prepareRecord(JSON.parse(out), entries)).toEqual(JSON.parse(out));
  });

  it("значение с именем пользователя внутри — одна ссылка вместо всего", () => {
    const pair = [{ ref: "k1", value: `bob:${A}` }];
    expect(prepareRecord({ argv: ["-u", `bob:${A}`] }, pair)).toEqual({ argv: ["-u", K1] });
  });

  it("чужая ссылка под чувствительным именем остаётся, а с приставкой к секрету — нет", () => {
    expect(prepareRecord({ token: "credential_ref:mcp_token" }, entries)).toEqual({ token: "credential_ref:mcp_token" });
    expect(prepareRecord({ password: `credential_ref:mcp_token ${TAIL}` }, entries)).toEqual({ password: M });
    expect(prepareRecord({ password: `${K1} ${TAIL}` }, entries)).toEqual({ password: `${K1}${M}` });
  });

  it("элемент списка после флага — ссылка и отметка остатка", () => {
    expect(prepareRecord({ argv: ["--password", S] }, entries)).toEqual({ argv: ["--password", `${K1}${M}`] });
    expect(prepareRecord({ argv: ["-u", `bob:${S}`] }, entries)).toEqual({ argv: ["-u", `bob:${K1}${M}`] });
  });
});

// Находка сравнения с базой: токен, узнаваемый только после замены значения отметкой, подготовка тоже прячет.
describe("P7-08d r1: подготовка прячет то же, что redactRecord", () => {
  const AK = "AKI" + "A" + "Q7W2".repeat(4);
  it("токен по форме, приклеенный к известному значению", () => {
    const input = { note: `${AK} ${AK}${V} end` };
    expect(redactRecord(input, [V])).toEqual({ note: "[redacted] [redacted][redacted] end" });
    const out = prepareRecord(input, ENTRIES);
    expect(out).toEqual({ note: `[redacted] [redacted]${R} end` });
    expect(prepareRecord(out, ENTRIES)).toEqual(out);
  });
});

describe("P7-08d r1: рост подготовки записи линеен", () => {
  const AK = "AKI" + "A" + "Q7W2".repeat(4);
  it.each([`password=${V}tail `, `${AK} ${AK}${V} `, "[redacted] credential_ref:k1 ", `"api_key": "${V}x", `])(
    "повтор %j", { timeout: HANG_MS }, (unit) => {
      expectLinearGrowth((size) => {
        const record = { note: filled(unit, size), password: filled(unit, size) };
        return () => prepareRecord(record, ENTRIES);
      });
    });
});

describe("P7-08d r1: чужая готовая ссылка шаблонами не разрывается", () => {
  it("после Bearer вне чувствительного имени", () => {
    const input = { note: "sent Bearer credential_ref:mcp_token" };
    expect(prepareRecord(input, ENTRIES)).toEqual(input);
  });
});
