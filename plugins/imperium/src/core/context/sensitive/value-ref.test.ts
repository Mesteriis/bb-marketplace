import { describe, expect, it } from "vitest";
import { scanText } from "./scan.ts";
import { credentialRef, eachView, replaceValues, resolveCredential, secretEntry } from "./value-ref.ts";

// Стоит первым в файле: `maxRSS` только растёт, а у каждого файла тестов свой процесс. До исправления было +426 МиБ.
describe("qa: память на 1 МиБ трёхслойного кодирования", () => {
  it("прирост пика процесса меньше 180 МиБ", () => {
    const before = process.resourceUsage().maxRSS;
    for (const unit of ["%2525+\\\\n", "é\\t%20+", "+%2B\\u002b"]) {
      replaceValues(unit.repeat(Math.ceil((1 << 20) / unit.length)).slice(0, 1 << 20), [{ ref: "q", value: "Qcanary1" }]);
    }
    expect((process.resourceUsage().maxRSS - before) / 1024).toBeLessThan(180);
  });
});

const C1 = "SECRET-CANARY-1";
const C2 = "SECRET-CANARY-2";

describe("credentialRef: ссылка `credential_ref:<id>` (проверка 2)", () => {
  it("идентификатор db-main даёт ссылку credential_ref:db-main", () => {
    expect(credentialRef("db-main")).toEqual({ ok: true, value: "credential_ref:db-main" });
  });

  it("идентификатор из 64 знаков принимается, из 65 — invalid_ref", () => {
    expect(credentialRef("a".repeat(64))).toEqual({ ok: true, value: `credential_ref:${"a".repeat(64)}` });
    expect(credentialRef("a".repeat(65))).toEqual({ ok: false, code: "invalid_ref" });
  });

  it.each(["", "Has Space", "UPPER", "-leading", "a/b"])("идентификатор %j отклоняется invalid_ref", (id) => {
    expect(credentialRef(id)).toEqual({ ok: false, code: "invalid_ref" });
  });
});

describe("secretEntry: значение обязательно непустое", () => {
  it("пустое значение отклоняется invalid_secret", () => {
    expect(secretEntry("c1", "")).toEqual({ ok: false, code: "invalid_secret" });
  });

  it("непустое значение принимается", () => {
    expect(secretEntry("c1", C1)).toEqual({ ok: true, value: { ref: "c1", value: C1 } });
  });
});

describe("replaceValues: значение заменяется ссылкой, текст модели не содержит значения (проверка 1, 2)", () => {
  it("два значения заменяются ссылками по порядку в тексте", () => {
    const text = `token=${C1} and ${C2}`;
    expect(replaceValues(text, [{ ref: "c1", value: C1 }, { ref: "c2", value: C2 }])).toBe(
      "token=credential_ref:c1 and credential_ref:c2",
    );
  });

  it("при вложенных значениях сначала заменяется более длинное: abcdef → long, а не short+def", () => {
    expect(replaceValues("abcdef", [{ ref: "short", value: "abc" }, { ref: "long", value: "abcdef" }])).toBe(
      "credential_ref:long",
    );
  });

  it("текст без значений не меняется", () => {
    expect(replaceValues("hello", [{ ref: "c1", value: C1 }])).toBe("hello");
  });
});

describe("resolveCredential: разрешение отдельно от контекста модели (проверка 2)", () => {
  const store = new Map([["c1", C1]]);

  it("без выданного разрешения значение не возвращается: not_granted", () => {
    expect(resolveCredential("c1", new Set(), store)).toEqual({ ok: false, code: "not_granted" });
  });

  it("с разрешением возвращается значение", () => {
    expect(resolveCredential("c1", new Set(["c1"]), store)).toEqual({ ok: true, value: C1 });
  });

  it("неизвестная ссылка — unknown_ref; плохой формат — invalid_ref", () => {
    expect(resolveCredential("c9", new Set(["c9"]), store)).toEqual({ ok: false, code: "unknown_ref" });
    expect(resolveCredential("bad ref", new Set(["bad ref"]), store)).toEqual({ ok: false, code: "invalid_ref" });
  });
});

// ── T1183: ссылка вместо значения в любой записи ──
describe("replaceValues: формы записи значения", () => {
  const P = "p@ss w0rd/1";
  const db = [{ ref: "db", value: P }];
  it.each([
    ["как есть", `u ${P} v`, "u credential_ref:db v"],
    ["percent", "u=p%40ss%20w0rd%2F1&v", "u=credential_ref:db&v"],
    ["form", "u=p%40ss+w0rd%2f1", "u=credential_ref:db"],
    ["знак \\uXXXX", "p\\u0040ss w0rd/1", "credential_ref:db"],
  ])("%s", (_name, input, expected) => {
    expect(replaceValues(input, db)).toBe(expected);
  });

  it("частичное пересечение: обе ссылки, хвоста нет", () => {
    const entries = [{ ref: "a", value: "alpha-CANARY" }, { ref: "b", value: "CANARY-omega-tail" }];
    expect(replaceValues("<alpha-CANARY-omega-tail>", entries)).toBe("<credential_ref:a credential_ref:b>");
  });

  it("повторный проход не портит ссылку, даже если значение входит в неё", () => {
    const entries = [{ ref: "c1", value: "c" }, { ref: "key1", value: "ey" }];
    const once = replaceValues("c ey", entries);
    expect(once).toBe("credential_ref:c1 credential_ref:key1");
    expect(replaceValues(once, entries)).toBe(once);
  });

  it.each([32_768, 1_048_576])("значение из %i знаков заменяется без исключения", (n) => {
    const value = "Zq9+".repeat(n / 4);
    expect(replaceValues(`a ${value} b`, [{ ref: "big", value }])).toBe("a credential_ref:big b");
  });

  it("secretEntry отклоняет плохую ссылку", () => {
    expect(secretEntry("Bad Ref", "v")).toEqual({ ok: false, code: "invalid_ref" });
  });
});

describe("eachView: представления текста", () => {
  it("один и тот же раскодированный текст посещается один раз, в каком бы порядке его ни получили", () => {
    const seen: string[] = [];
    eachView("%41\\n", (view) => seen.push(view.text));
    expect(seen).toEqual(["%41\\n", "A\\n", "A\n", "%41\n"]);
  });

  it("позиции раскодированного знака переводятся в исходные", () => {
    const spans: { text: string; a: number; z: number }[] = [];
    eachView("x%41y", (view) => spans.push({ text: view.text, ...(({ start, end }) => ({ a: start, z: end }))(view.source(1, 2)) }));
    expect(spans).toEqual([{ text: "x%41y", a: 1, z: 2 }, { text: "xAy", a: 1, z: 4 }]);
  });
});

describe("eachView: найденное ближе к исходному раскрывается ещё раз", () => {
  // Текст « \» виден сначала через percent на глубине 3, а затем короче — и только отсюда раскрывается дальше.
  it("вход `+\\%5C\\` даёт и представление после третьего слоя", () => {
    const seen: string[] = [];
    eachView("+\\%5C\\", (view) => seen.push(view.text));
    expect(seen).toContain(" \\");
  });
});

// ── P7-08d (4): перекрытие находки сканера и известного значения — в координатах исходного текста. ──
describe("P7-08d (4): ссылка на месте значения, остаток находки — отметкой", () => {
  const T = "gh" + "p_" + "0123456789abcdefghijklmnopqrstuvwxyz";
  const run = (text: string, value: string) => replaceValues(text, [{ ref: "k1", value }], scanText(text));

  it.each([
    ["значение внутри токена", `a ${T} b`, T.slice(10, 20), "a [redacted]credential_ref:k1[redacted] b"],
    ["значение равно токену", `a ${T} b`, T, "a credential_ref:k1 b"],
    ["значение длиннее токена с обеих сторон", `a <${T}> b`, `<${T}>`, "a credential_ref:k1 b"],
    ["значение начинается в токене и продолжается дальше", `a ${T}.TAILzz b`, `${T.slice(30)}.TAILzz`, "a [redacted]credential_ref:k1 b"],
    ["значение кончается в токене", `a HEADzz.${T} b`, `HEADzz.${T.slice(0, 10)}`, "a credential_ref:k1[redacted] b"],
  ])("%s", (_name, text, value, expected) => {
    expect(run(text, value)).toBe(expected);
    expect(run(expected, value)).toBe(expected);
  });

  it("без находок замена прежняя", () => {
    expect(replaceValues("x zq9value y", [{ ref: "k1", value: "zq9value" }])).toBe("x credential_ref:k1 y");
  });
});
