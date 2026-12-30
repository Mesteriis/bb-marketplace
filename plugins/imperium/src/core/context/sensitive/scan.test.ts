import { describe, expect, it, vi } from "vitest";
import { expectLinearGrowth, filled, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { maskText, scanText, screenPackage, secretPath } from "./scan.ts";

// Строки собираются из частей: имена файлов окружения и ключей не записаны подряд в исходнике.
const DOT_ENV = "." + "env";
const ID_RSA = "id_" + "rsa";
const PEM = "." + "pem";
// Выдуманный токен-последовательность: 4 знака префикса и 36 знаков тела (не настоящий ключ).
const GH = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz";

describe("scanText: токен формата ghp_… (проверка 4)", () => {
  it("токен из 36 знаков в тексте находится с позициями", () => {
    expect(scanText(`token ${GH}`)).toEqual([{ kind: "github_token", start: 6, end: 46 }]);
  });

  it("тело из 35 знаков не считается токеном", () => {
    expect(scanText("token " + GH.slice(0, 39))).toEqual([]);
  });

  it("префикс gho_ с телом 36 знаков тоже находится", () => {
    expect(scanText("gho_" + GH.slice(4))).toEqual([{ kind: "github_token", start: 0, end: 40 }]);
  });

  it("заголовок закрытого PEM-ключа находится как private_key", () => {
    expect(scanText("-----BEGIN RSA PRIVATE KEY-----")).toEqual([
      { kind: "private_key", start: 0, end: 31 },
    ]);
  });

  it("обычный текст без признаков не даёт находок", () => {
    expect(scanText("hello world")).toEqual([]);
  });
});

describe("maskText: находка маскируется в тексте", () => {
  it("токен заменяется [redacted], остальной текст сохраняется", () => {
    expect(maskText(`x ${GH} y`)).toBe("x [redacted] y");
  });

  it("текст без находок не меняется", () => {
    expect(maskText("hello")).toBe("hello");
  });
});

describe("secretPath: пути файлов окружения и ключей (проверка 3)", () => {
  it.each([
    ["config/" + DOT_ENV, true],
    [DOT_ENV, true],
    [DOT_ENV + ".local", true],
    ["keys/" + ID_RSA, true],
    ["certs/server" + PEM, true],
  ])("путь %s — секретный: %s", (path, expected) => {
    expect(secretPath(path)).toBe(expected);
  });

  it.each(["environment.md", "docs/readme.md", "keys/" + ID_RSA + ".pub"])("путь %s — не секретный", (path) => {
    expect(secretPath(path)).toBe(false);
  });
});

describe("screenPackage: пакет с секретным путём отклоняется, находки в тексте маскируются", () => {
  it("секретный путь отклоняет пакет кодом secret_path", () => {
    expect(screenPackage({ paths: ["a.md", "config/" + DOT_ENV], texts: [] })).toEqual({
      ok: false,
      code: "secret_path",
    });
  });

  it("токен в тексте маскируется и считается: masked 1", () => {
    expect(screenPackage({ paths: ["a.md"], texts: [`token ${GH}`] })).toEqual({
      ok: true,
      value: { texts: ["token [redacted]"], masked: 1 },
    });
  });

  it("два токена в разных текстах: masked 2", () => {
    const r = screenPackage({ paths: [], texts: [GH, `x ${GH}`] });
    expect(r).toEqual({ ok: true, value: { texts: ["[redacted]", "x [redacted]"], masked: 2 } });
  });

  it("чистый пакет проходит без маскировки: masked 0", () => {
    expect(screenPackage({ paths: ["a.md"], texts: ["hello"] })).toEqual({
      ok: true,
      value: { texts: ["hello"], masked: 0 },
    });
  });
});

describe("maskText: заголовок PEM-ключа маскируется (мутация M10)", () => {
  // T1183: заголовок без строки END вымарывается до конца текста — иначе после него остаётся тело ключа (critical ревью T1178).
  it("заголовок без END вымарывается вместе с остатком текста", () => {
    expect(maskText("key -----BEGIN RSA PRIVATE KEY----- end")).toBe("key [redacted]");
  });
});

// ── T1183: таблица форм — токены, ключи, пути (P7-08, проверки (3) и (4)) ──
const M = "[redacted]";
const BODY = "Zm9vYmFy" + "Q0FOQVJZ" + "c2VjcmV0"; // выдуманное «тело» ключа
const begin = (kind: string): string => "-----BEGIN " + kind + "PRIVATE KEY-----";
const end = (kind: string): string => "-----END " + kind + "PRIVATE KEY-----";

describe("токен находится в любой записи", () => {
  it.each(["ghp_", "gho_", "ghu_", "ghs_", "ghr_"])("T1 префикс %s", (prefix) => {
    expect(maskText(prefix + GH.slice(4))).toBe(M);
  });

  it.each([
    ["T2 после \\n в JSON", `{"log":"a\\n${GH}"}`, `{"log":"a\\n${M}"}`],
    ["T3 после \\t в JSON", `"\\t${GH}"`, `"\\t${M}"`],
    ["T4 после _", `tok_${GH}`, `tok_${M}`],
    ["T5 после %3D", `q%3D${GH}&v=1`, `q%3D${M}&v=1`],
    ["T6 вплотную к буквам", `abc${GH}`, `abc${M}`],
    ["T7 тело длиннее 36 знаков", `${GH}AB12 end`, `${M} end`],
    ["T8 github_pat_", "x github_" + "pat_" + "11ABCDEFG0123456789_abcdEFGH end", `x ${M} end`],
    ["T9 префикс в percent", `ghp%5F${GH.slice(4)}`, M],
  ])("%s", (_name, input, expected) => {
    expect(maskText(input)).toBe(expected);
  });

  it.each(["ghp_ prefix", "github_" + "pat_short", GH.slice(0, 39)])("%j — не трогается", (input) => {
    expect(maskText(input)).toBe(input);
  });
});

describe("закрытый ключ вымарывается целиком, а не только заголовок", () => {
  it.each(["", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED "])("P1 блок %j", (kind) => {
    const block = `${begin(kind)}\n${BODY}\n${BODY}==\n${end(kind)}`;
    expect(maskText(`a\n${block}\nz`)).toBe(`a\n${M}\nz`);
    expect(scanText(block)).toEqual([{ kind: "private_key", start: 0, end: block.length }]);
  });

  const PGP = "-----BEGIN PGP " + "PRIVATE KEY BLOCK-----";
  const SSH2 = "---- BEGIN SSH2 ENCRYPTED " + "PRIVATE KEY ----";
  it.each([
    ["P2 PGP-блок", `a ${PGP}\n${BODY}\n-----END PGP ` + "PRIVATE KEY BLOCK----- z", `a ${M} z`],
    ["P3 без END — до конца текста", `a ${begin("RSA ")}\n${BODY}\ntail`, `a ${M}`],
    ["P4 только END — от начала текста", `${BODY}\n${end("RSA ")}\nz`, `${M}\nz`],
    ["P5 в строке JSON", `{"k":"${begin("")}\\n${BODY}\\n${end("")}\\n"}`, `{"k":"${M}\\n"}`],
    ["P6 два блока, текст между цел", `${begin("")}\n${BODY}\n${end("")} mid ${begin("")}\n${BODY}\n${end("")}`, `${M} mid ${M}`],
    ["P7 формат с четырьмя дефисами", `${SSH2}\n${BODY}\n---- END SSH2 ENCRYPTED ` + "PRIVATE KEY ----", M],
  ])("%s", (_name, input, expected) => {
    expect(maskText(input)).toBe(expected);
  });

  it.each([
    "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
    "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
    "the private key is stored elsewhere",
  ])("%j — не трогается", (input) => {
    expect(maskText(input)).toBe(input);
  });

  it("пакет с ключом: тело не остаётся, masked 1", () => {
    expect(screenPackage({ paths: [], texts: [`${begin("RSA ")}\n${BODY}\n${end("RSA ")}`] })).toEqual({
      ok: true,
      value: { texts: [M], masked: 1 },
    });
  });
});

describe("путь секретного файла в любой записи (проверка 3, R26-08)", () => {
  const E = DOT_ENV;
  const SSH = "." + "ssh";
  it.each([
    ["регистр", "config/" + E.toUpperCase()],
    ["смешанный регистр", "." + "Env.Local"],
    ["имя с префиксом", "deploy/prod" + E],
    ["суффикс через дефис", E + "-production"],
    ["копия", E + ".bak"],
    ["файл direnv", E + "rc"],
    ["обратная черта", "config\\" + E],
    ["хвостовая черта", "config/" + E + "/"],
    ["пробел в конце", E + " "],
    ["каталог с этим именем", E + "/inner.txt"],
    ["URI с ?rev=", "repo://p/config/" + E + "?rev=abc123"],
    ["URI с #L1", "repo://p/" + E + "#L1"],
    ["диапазон строк", "repo://p/" + ID_RSA + "#L1-L9"],
    ["percent в пути", "repo://p/%2E" + "env"],
    ["пример тоже отклоняется", E + ".example"],
    ["ключ заглавными", "keys/" + ID_RSA.toUpperCase()],
    ["ed25519", "h/" + SSH + "/id_" + "ed25519"],
    ["ecdsa", "id_" + "ecdsa"],
    ["dsa", "id_" + "dsa"],
    ["ключ на устройстве", "id_" + "ed25519_sk"],
    ["копия ключа", ID_RSA + ".bak"],
    ["ключ с именем", ID_RSA + "_work"],
    ["PEM заглавными", "certs/S" + PEM.toUpperCase()],
    ["PEM с ?v=1", "certs/a" + PEM + "?v=1"],
    ["PEM с #L3", "certs/a" + PEM + "#L3"],
    ["расширение key", "tls/server" + ".key"],
    ["p12", "a" + ".p12"],
    ["pfx", "a" + ".pfx"],
    ["ppk", "a" + ".ppk"],
    ["netrc", "home/." + "netrc"],
    ["npmrc", "." + "npmrc"],
    ["pypirc", "." + "pypirc"],
    ["pgpass", "." + "pgpass"],
    ["git-credentials", "." + "git-credentials"],
    ["ключи облака", "h/." + "aws/" + "credentials"],
  ])("%s", (_name, path) => {
    expect(secretPath(path)).toBe(true);
    expect(screenPackage({ paths: [path], texts: [] })).toEqual({ ok: false, code: "secret_path" });
  });

  it.each([
    "environment.md", "src/env.ts", "src/vite-env.d.ts", "docs/envelope.md", "keys/" + ID_RSA.toUpperCase() + ".PUB",
    "repo://p/" + ID_RSA + ".pub#L1", "src/core/i18n/keys/application.ts", "docs/monkey.md", "src/credentials.ts",
    "src/identity.ts", "repo://p/a.md?rev=1#L1",
  ])("%s — не секретный", (path) => {
    expect(secretPath(path)).toBe(false);
  });

  it.each(["/", "a", ".", E, "%2E", "id_", "?", "#"])("время на пути из повторов %j растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const path = filled(unit, size) + "\n";
      return () => secretPath(path);
    });
  });
});

describe("обратная черта перед именем, которое сверяется с начала отрезка", () => {
  it.each(["h\\" + ID_RSA, "h\\." + "aws\\" + "credentials", "h\\." + "netrc"])("%j — секретный", (path) => {
    expect(secretPath(path)).toBe(true);
  });
});

// ── T1183-r2: пробы ревью T1187 (пути, вложенный BEGIN, счёт находок). ──
describe("r2: пути", () => {
  const SSH = "." + "ssh";
  it.each([
    SSH + "/config", SSH + "/deploy_key", "h/." + "docker/config.json", "h/." + "kube/config", "kubeconfig",
    "secrets.yaml", "credentials.json", "service-account.json", "." + "htpasswd", "terraform.tfstate", "a.jks",
    "a.keystore", "a.p8", "a.der", "a.asc", "a.gpg", "a.kdbx", "." + "vault-token", "." + "my.cnf", "." + "yarnrc.yml",
    "gh/hosts.yml", ID_RSA + "%00.pub", "\uff0e" + "env", "/proc/self/environ", "/proc/123/environ",
    "repo://p/prod" + DOT_ENV + "?x=a.ts",
  ])("%j — секретный", (path) => {
    expect(secretPath(path)).toBe(true);
  });

  it.each([
    "docs/process" + DOT_ENV + ".md", "src/config" + DOT_ENV + ".ts", "src/" + ID_RSA + ".test.ts", SSH + "/id.pub",
    "docs/secrets.md", "src/kube/config", "src/hosts.yml", "docs/environ",
  ])("%j — не секретный", (path) => {
    expect(secretPath(path)).toBe(false);
  });
});

describe("r2: выжившие мутации ревью", () => {
  it("второй BEGIN внутри блока не сдвигает начало", () => {
    expect(maskText(`${begin("")}\nA1\n${begin("")}\nB2\n${end("")}`)).toBe(M);
  });

  it("masked считает находки, а не тексты", () => {
    expect(screenPackage({ paths: [], texts: [`${GH} ${GH}`] })).toEqual({ ok: true, value: { texts: [`${M} ${M}`], masked: 2 } });
  });
});

describe("r2: перевод строк и пример — отклоняются намеренно", () => {
  it.each(["i18n/translation" + ".key", "a/" + DOT_ENV + ".example"])("%j — секретный", (path) => {
    expect(secretPath(path)).toBe(true);
  });
});

// ── P7-08c (D330): токены поставщиков по форме. Образцы собираются из частей и настоящими ключами не являются. ──
const cycle = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
const mixed = (length: number): string => cycle("aB3d", length); // цифры, строчные и заглавные
const hex = (length: number): string => cycle("0a1f", length);
const digits = (length: number): string => cycle("1234567890", length);
const upper = (length: number): string => cycle("Q7W2", length);

const SK = "s" + "k-";
const XOXB = "xox" + "b-";
const AKIA = "AKI" + "A";
const GLPAT = "glp" + "at-";
const jwt = (head: number, body: number, sign: number): string => `${"ey" + "J"}${mixed(head)}.${"ey" + "J"}${mixed(body)}.${mixed(sign)}`;

const TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["JWT", jwt(17, 20, 43)],
  ["sk- смешанный 48", SK + mixed(48)],
  ["sk-proj- 40", SK + "proj-" + mixed(40)],
  ["sk-ant-api03- 40", SK + "ant-api03-" + mixed(40)],
  ["xoxb с двумя группами цифр", `${XOXB}${digits(12)}-${digits(12)}-${mixed(24)}`],
  ["sk- hex 32", SK + hex(32)],
  ["sk- подпрефикс и hex 64", SK + "xx-v1-" + hex(64)],
  ["AKIA и 16", AKIA + upper(16)],
  ["glpat и 20", GLPAT + mixed(20)],
];

describe("P7-08c (1): токен поставщика маскируется, остальной текст прежний", () => {
  it.each(TOKENS)("%s — в прозе, после =, после перевода строки и внутри строки JSON", (_name, token) => {
    const places = [
      (value: string) => `before ${value} after.`,
      (value: string) => `id=${value};x`,
      (value: string) => `line\n${value}\nnext`,
      (value: string) => JSON.stringify({ a: "x\n" + value, b: 1 }),
    ];
    for (const place of places) expect(maskText(place(token))).toBe(place(M));
    expect(scanText(token)).toEqual([{ kind: "provider_token", start: 0, end: token.length }]);
  });

  it.each(TOKENS)("%s — в кавычках, в скобках и после percent-кодированного =", (_name, token) => {
    expect(maskText(`"${token}" (${token}) id%3D${token}`)).toBe(`"${M}" (${M}) id%3D${M}`);
  });

  it("пакет маскирует и считает токены поставщиков", () => {
    expect(screenPackage({ paths: ["a.md"], texts: [`a ${jwt(17, 20, 43)} b ${AKIA + upper(16)}`] })).toEqual({
      ok: true,
      value: { texts: [`a ${M} b ${M}`], masked: 2 },
    });
  });
});

describe("P7-08c (2): обычные слова, хэши и короткие формы остаются", () => {
  it.each([
    "task-force-alpha", "risk-based-approach", "desk-top", "sk-learn", "sk-SK", SK + hex(31), "sk-deadbeef", hex(32),
    "sk-spinner-fade-in-animation-wrapper-element", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0", jwt(4, 4, 4), hex(64),
    upper(20) + AKIA + upper(40), AKIA + upper(15), AKIA + upper(17), "xoxb-team", "glpat-short", "git commit sk-1",
    // Длинное имя с `sk-` внутри слова: без левой границы формы оно подошло бы под смешанный вид.
    "task-force-Alpha-2026-rollout-plan-for-the-team",
  ])("%j — побайтно прежнее", (input) => {
    expect(maskText(input)).toBe(input);
    expect(scanText(input)).toEqual([]);
  });
});

describe("P7-08c: границы длины и алфавита", () => {
  it.each([
    ["JWT: по 8, 8 и 16 знаков", jwt(8, 8, 16)],
    ["sk- смешанный 32", SK + mixed(32)],
    ["sk- hex 32 и дальше подчёркивание", SK + hex(32) + "_"],
    ["sk- hex 31 и заглавная — уже смешанный вид", SK + hex(31) + "Z"],
    ["xoxb: 6 цифр и 16 знаков", `${XOXB}${digits(6)}-${mixed(16)}`],
    ["glpat 20 с дефисом и подчёркиванием", GLPAT + "ab-_" + mixed(16)],
  ])("%s — токен", (_name, input) => {
    expect(maskText(input).startsWith(M)).toBe(true);
  });

  it.each([
    ["JWT: голова 7", jwt(7, 8, 16)],
    ["JWT: середина 7", jwt(8, 7, 16)],
    ["JWT: подпись 15", jwt(8, 8, 15)],
    ["JWT: вторая часть не с eyJ", `${"ey" + "J"}${mixed(8)}.${mixed(11)}.${mixed(16)}`],
    ["sk- смешанный 31", SK + mixed(31)],
    ["sk-: только цифры и строчные, не hex", SK + cycle("ab3z", 40)],
    ["sk-: заглавные без цифры", SK + cycle("aBcD", 40)],
    ["sk- hex только из цифр", SK + digits(32)],
    ["sk- hex только из букв", SK + cycle("abcdef", 32)],
    ["sk- hex 32 и дальше буква", SK + hex(32) + "z"],
    ["xoxb: 5 цифр", `${XOXB}${digits(5)}-${mixed(16)}`],
    ["xoxb: 15 знаков", `${XOXB}${digits(6)}-${mixed(15)}`],
    ["AKIA со строчной", AKIA + upper(15) + "a"],
    ["glpat 19", GLPAT + mixed(19)],
  ])("%s — не токен", (_name, input) => {
    expect(maskText(input)).toBe(input);
  });

  it.each(TOKENS)("%s — слева буква или цифра: это часть слова", (_name, token) => {
    for (const left of ["x", "Z", "7"]) expect(maskText(left + token)).toBe(left + token);
  });

  it.each(TOKENS)("%s — слева _ или - границе не мешают", (_name, token) => {
    for (const left of ["_", "-"]) expect(maskText(left + token)).toBe(left + M);
  });

  it("JWT после точки и с точкой в конце фразы", () => {
    const token = jwt(17, 20, 43);
    expect(maskText(`t.${token}.`)).toBe(`t.${M}.`);
  });

  // Ограничение best effort (§4.6): разрезанное переносом строки или кавычками по форме не находится.
  it.each(TOKENS)("%s — разрезанный пополам не находится", (_name, token) => {
    const [head, tail] = [token.slice(0, 12), token.slice(12)];
    for (const gap of ["\n", '" "']) expect(maskText(head + gap + tail)).toContain(tail);
  });

  it.each(TOKENS)("%s — повторная маскировка ничего не меняет", (_name, token) => {
    const once = maskText(`a ${token}-b ${token}`);
    expect(maskText(once)).toBe(once);
  });
});

describe("P7-08c (3): токены GitHub и ключи PEM — прежние виды", () => {
  it("вид github_token и private_key не изменился", () => {
    expect(scanText(GH)).toEqual([{ kind: "github_token", start: 0, end: GH.length }]);
    const block = `${begin("")}\nA1\n${end("")}`;
    expect(scanText(block)).toEqual([{ kind: "private_key", start: 0, end: block.length }]);
  });

  it("GitHub по-прежнему без левой границы", () => {
    expect(maskText("abc" + GH)).toBe("abc" + M);
  });
});

describe("P7-08c: время на патологических входах растёт линейно", () => {
  it.each([
    "eyJ", "eyJ_", "eyJ-", "eyJa.", ".eyJ", `${"ey" + "J"}aaaaaaaa.${"ey" + "J"}aaaaaaaa.`, "sk-", "-sk-", "sk-a_",
    "sk-0a.", "xoxb-111111-", "AKIA-", "glpat-", "-glpat-", "a.b.",
  ])("повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => maskText(text);
    });
  });
});

describe("P7-08c: хвост после шестнадцатеричного тела", () => {
  it("вымарывается тело, а не приклеенные следом через дефис или подчёркивание слова", () => {
    expect(maskText(`${SK}${hex(32)}-suffix tail`)).toBe(`${M}-suffix tail`);
    expect(maskText(`${SK}${hex(32)}_suffix`)).toBe(`${M}_suffix`);
  });
});

// ── P7-08c, расширение (а) по решению координатора: маршрутизируемый токен GitLab с хвостом версии, длины и CRC. ──
// Формы: генератор GitLab `.<2>.<2+7>` (lib/authn/token_field/generator/routable_token.rb) и правило gitleaks `.<9>`.
const b36 = (length: number): string => cycle("0z1a9k", length);

describe("P7-08c (а): маршрутизируемый glpat вымарывается вместе с хвостом", () => {
  const body = GLPAT + mixed(40);
  it.each([
    ["версия, длина и CRC", `${body}.01.${b36(9)}`],
    ["длина и CRC без версии", `${body}.${b36(9)}`],
    ["тело 300 знаков", `${GLPAT}${mixed(300)}.01.${b36(9)}`],
  ])("%s", (_name, token) => {
    expect(maskText(`t ${token} z`)).toBe(`t ${M} z`);
    expect(maskText(`t ${token}. Next`)).toBe(`t ${M}. Next`);
    expect(scanText(token)).toEqual([{ kind: "provider_token", start: 0, end: token.length }]);
    expect(maskText(maskText(token))).toBe(M);
  });

  it.each([
    ["хвост 8", `.01.${b36(8)}`],
    ["хвост 10", `.01.${b36(10)}`],
    ["хвост с заглавными", `.01.${"A".repeat(9)}`],
    ["версия из трёх знаков", `.012.${b36(9)}`],
    ["расширение файла", ".json"],
  ])("%s — вымарывается только тело", (_name, tail) => {
    expect(maskText(`${body}${tail}`)).toBe(`${M}${tail}`);
  });

  it.each([`${GLPAT}short.01.${b36(9)}`, `x${body}.01.${b36(9)}`])("%j — не токен", (input) => {
    expect(maskText(input)).toBe(input);
  });

  it.each([`${GLPAT}${mixed(20)}.`, `${GLPAT}${mixed(20)}.01.`, `-${GLPAT}a.01.`, ".01."])(
    "повтор %j: время растёт линейно",
    { timeout: HANG_MS },
    (unit) => {
      expectLinearGrowth((size) => {
        const text = filled(unit, size);
        return () => maskText(text);
      });
    },
  );
});

// ── P7-08c, расширение (б) по решению координатора: временные ключи AWS `ASIA…` — та же форма, что `AKIA`. ──
const ASIA = "ASI" + "A";

describe("P7-08c (б): ASIA и 16 знаков", () => {
  it("маскируется в прозе, после =, после перевода строки и внутри строки JSON", () => {
    const token = ASIA + upper(16);
    for (const place of [`before ${token} after.`, `id=${token};x`, `line\n${token}\nnext`, JSON.stringify({ a: "x\n" + token })]) {
      expect(maskText(place)).toBe(place.replace(token, M));
    }
    expect(scanText(token)).toEqual([{ kind: "provider_token", start: 0, end: 20 }]);
    expect(maskText(maskText(`_${token}-`))).toBe(`_${M}-`);
  });

  it.each([
    ["15 знаков", ASIA + upper(15)],
    ["17 знаков", ASIA + upper(17)],
    ["со строчной", ASIA + upper(15) + "a"],
    ["строчный префикс", "Asia" + upper(16)],
    ["через подчёркивание", "ASIA_PACIFIC_NORTH_EAST"],
    ["внутри длинного идентификатора", "XK" + ASIA + upper(16)],
    ["в середине хэша", upper(20) + ASIA + upper(40)],
    ["слово", "ASIAPACIFIC"],
    ["разорванный переносом строки", `${ASIA}${upper(8)}\n${upper(8)}`],
  ])("%s — не токен", (_name, input) => {
    expect(maskText(input)).toBe(input);
  });

  it.each(["ASIA", "ASIA-", "-ASIAASIA", `${ASIA}${upper(17)} `])("повтор %j: время растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => maskText(text);
    });
  });
});

// ── T1225-r1 (ревью T1239): управляющие последовательности терминала — не часть слова перед токеном. ──
const E = "\x1b";
const ALL_TOKENS: ReadonlyArray<readonly [string, string]> = [...TOKENS, ["ASIA и 16", ASIA + upper(16)]];
// Каждая обёртка: что стоит перед токеном и что после него.
const ANSI_WRAPS: ReadonlyArray<readonly [string, string, string]> = [
  ["цвет перед", `${E}[31m`, ""],
  ["цвет после", "", `${E}[0m`],
  ["цвет с обеих сторон", `${E}[31m`, `${E}[0m`],
  ["вложенные коды", `${E}[1m${E}[38;5;196m${E}[4m`, `${E}[24m${E}[39m${E}[22m`],
  ["жирный и цвет одним кодом", `${E}[1;31m`, `${E}[0m`],
  ["очистка строки", `${E}[K`, `${E}[2K`],
  ["пустой сброс и смена набора", `${E}(B${E}[m`, `${E}(B`],
  ["заголовок окна с BEL", `${E}]0;build\x07`, `${E}]0;done\x07`],
  ["гиперссылка с ST", `${E}]8;;https://h.example${E}\\`, `${E}]8;;${E}\\`],
  ["восьмибитный CSI", "\x9b32m", "\x9b0m"],
  ["сохранение курсора", `${E}7`, `${E}8`],
  ["запись \\033", "\\033[32m", "\\033[0m"],
  ["запись \\e", "\\e[1;32m", "\\e[0m"],
  ["запись cat -v", "^[[32m", "^[[0m"],
  ["BEL записью \\007", "\\033]0;t\\007", ""],
  ["BEL записью \\a", "\\e]0;t\\a", ""],
  ["запись \\x1b", "\\x1b[31m", "\\x1b[0m"],
  ["запись \\u001b внутри JSON", '{"l":"\\u001b[31m', '\\u001b[0m"}'],
];

describe("r1 (1): токен в цветном выводе терминала", () => {
  describe.each(ANSI_WRAPS)("%s", (_wrap, before, after) => {
    it.each(ALL_TOKENS)("%s", (_name, token) => {
      expect(maskText(`out ${before}${token}${after} end`)).toBe(`out ${before}${M}${after} end`);
    });
  });

  it("позиции находки — только токен, управляющая последовательность не входит", () => {
    const token = AKIA + upper(16);
    expect(scanText(`${E}[31m${token}${E}[0m`)).toEqual([{ kind: "provider_token", start: 5, end: 25 }]);
  });

  it("токен внутри самой последовательности (адрес гиперссылки) по-прежнему находится", () => {
    const token = AKIA + upper(16);
    expect(maskText(`${E}]8;;https://h.example/?k=${token}${E}\\link`)).toBe(`${E}]8;;https://h.example/?k=${M}${E}\\link`);
  });

  it("буква перед токеном без управляющей последовательности — по-прежнему часть слова", () => {
    const token = AKIA + upper(16);
    for (const input of [`m${token}`, `31m${token}`, `[31m${token}`]) expect(maskText(input)).toBe(input);
    expect(maskText(`x${E}[31m ${E}[0my${token}`)).toContain(token);
  });

  it.each([`${E}[31m`, `${E}[`, `${E}]0;`, E, "\\033[", "^[[", `${E}[0;1;38;5;`, "\x9b1;", `${E} `, "\\a", `${E}[31msk-`, `${E}[mAKIA`])(
    "повтор %j: время растёт линейно",
    { timeout: HANG_MS },
    (unit) => {
      expectLinearGrowth((size) => {
        const text = filled(unit, size);
        return () => maskText(text);
      });
    },
  );
});

describe("r1 L3: AKIA со строчной справа — не ключ", () => {
  it.each([AKIA, ASIA])("%s и 16 знаков, дальше строчные", (prefix) => {
    const input = prefix + upper(16) + "abc";
    expect(maskText(input)).toBe(input);
  });
});

describe("r1 (1): токен сразу за голым ESC", () => {
  // Замена последовательностей на пробелы съела бы первую букву токена: поэтому формы ищутся и в исходном тексте.
  it.each([SK + mixed(48), GLPAT + mixed(20)])("%j", (token) => {
    expect(maskText(`\x1b${token}`)).toBe(`\x1b${M}`);
  });
});

// ── T1225-r2 (повторное ревью T1264): записи ESC текстом и оборванная последовательность. ──
describe("r2 (2): записи escape-символа текстом", () => {
  describe.each(["\\0033", "\\E", "\\u{1b}", "\\u{001B}", "\\u{00001b}", "\\x{1b}", "&#27;", "&#x1b;", "\u241b"])("%j", (esc) => {
    it.each(ALL_TOKENS)("%s", (_name, token) => {
      expect(maskText(`a ${esc}[31m${token}${esc}[0m b`)).toBe(`a ${esc}[31m${M}${esc}[0m b`);
    });
  });
});

describe("r2 (2): оборванная последовательность перед токеном", () => {
  describe.each(["\x1b[31", "\x1b[", "\x1b[1;", "\x1b[38;5;196", "\\033[31", "\\E[31", "^[[31", "\x9b31", "\x1b("])("%j", (cut) => {
    it.each(ALL_TOKENS)("%s", (_name, token) => {
      expect(maskText(`a ${cut}${token} b`)).toBe(`a ${cut}${M} b`);
    });
  });

  it("без ESC «[31» перед токеном — по-прежнему часть слова", () => {
    const token = AKIA + upper(16);
    expect(maskText(`[31${token}`)).toBe(`[31${token}`);
  });

  it.each(["\\0033[31m", "\\u{1b}[", "&#27;[", "\\E", "\x1b[31;", "\u241b[", "\\u{", "&#"])("повтор %j: время растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => maskText(text);
    });
  });
});

// P7-08d (3к), D470: токен ищется и в представлении без оформления; скрывается весь диапазон с последовательностями.
describe("P7-08d (3к): последовательность внутри токена его не прячет", () => {
  describe.each(["\x1b[31m", "\\033[31m", "\\u{1b}[0m", "\x1b[38;5;196m"])("%j", (code) => {
    it.each([...ALL_TOKENS, ["ghp_", GH] as const])("%s", (_name, token) => {
      const [head, tail] = [token.slice(0, 8), token.slice(8)];
      const out = maskText(`a ${head}${code}${tail}\x1b[0m b`);
      expect(out).toBe(`a [redacted]\x1b[0m b`);
    });
  });

  it("несколько последовательностей в одном токене и текст вокруг не задет", () => {
    const pieces = [GH.slice(0, 3), GH.slice(3, 20), GH.slice(20)].join("\x1b[1m");
    expect(maskText(`before ${pieces} after`)).toBe("before [redacted] after");
    expect(scanText(`before ${pieces} after`)).toEqual([{ kind: "github_token", start: 7, end: 7 + pieces.length }]);
  });

  it.each(["\x1b[31m", "\x1b[31mab", "ghp_\x1b[0m"])("рост по числу последовательностей: %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => maskText(text);
    });
  });
});

// ── T1225-r3 (А): сбой сканера — вся строка считается находкой, путь — секретным. ──
describe("r3 (А): сбой сканера", () => {
  function whileBroken<T>(method: "matchAll" | "normalize", run: () => T): T {
    const spy = vi.spyOn(String.prototype, method).mockImplementation(() => {
      throw new RangeError("сбой");
    });
    try {
      return run();
    } finally {
      spy.mockRestore();
    }
  }

  it("scanText и maskText", () => {
    expect(whileBroken("matchAll", () => scanText("abc zq9wertz"))).toEqual([{ kind: "provider_token", start: 0, end: 12 }]);
    expect(whileBroken("matchAll", () => maskText("abc zq9wertz"))).toBe("[redacted]");
  });

  it("secretPath и screenPackage", () => {
    expect(whileBroken("normalize", () => secretPath("src/a.ts"))).toBe(true);
    expect(whileBroken("normalize", () => screenPackage({ paths: ["src/a.ts"], texts: [] }))).toEqual({ ok: false, code: "secret_path" });
  });
});

// ── T1323-r1: разорванный токен перед `:` либо `=` скрывается до последнего знака. ──
describe("P7-08d r1: знак присваивания после разорванного токена не открывает хвост", () => {
  const TAILS = [": expired", "=", ":", '":1', " : x", " = y"];
  describe.each(["\x1b[31m", "\\033[0m"])("%j", (code) => {
    it.each([...ALL_TOKENS, ["ghp_", GH] as const])("%s", (_name, token) => {
      for (const cut of [2, 8, token.length - 6]) {
        const split = `${token.slice(0, cut)}${code}${token.slice(cut)}`;
        for (const tail of TAILS) expect(maskText(`bad ${split}${tail}`), `${cut} ${tail}`).toBe(`bad [redacted]${tail}`);
      }
    });
  });

  it("за целым токеном после кода — имя поля: оно остаётся", () => {
    for (const name of ["password", "token", "secret", "pwd"]) {
      expect(maskText(`${GH}\x1b[0m${name}=v`)).toBe(`[redacted]\x1b[0m${name}=v`);
    }
  });

  it("за целым токеном после кода не имя поля: скрывается вместе с ним", () => {
    expect(maskText(`${GH}\x1b[0mRest42: v`)).toBe("[redacted]: v");
  });
});

describe("P7-08d r1: рост разорванных токенов перед знаком присваивания линеен", () => {
  const head = `${GH.slice(0, 8)}\x1b[31m${GH.slice(8)}`;
  it.each([
    ["много разорванных токенов", (size: number) => filled(`${head}: x `, size)],
    ["один длинный токен с множеством кодов", (size: number) => `gh${"p_"}${filled("a1B2\x1b[0m", size)}: x`],
    ["целый токен, код и имя поля", (size: number) => filled(`${GH}\x1b[0mpassword=x `, size)],
  ])("%s", { timeout: HANG_MS }, (_name, build) => {
    expectLinearGrowth((size) => {
      const text = build(size);
      return () => maskText(text);
    });
  });
});

describe("P7-08d r1: имя поля за целым токеном читается целиком", () => {
  it.each(["password.json", "x-api-key", "api_key", "webhook_url"])("%s", (name) => {
    expect(maskText(`${GH}\x1b[0m${name}=v`)).toBe(`[redacted]\x1b[0m${name}=v`);
  });
});

describe("P7-08d r1: хвост разорванного токена, похожий на имя поля, тоже скрывается", () => {
  it("часть до последовательности не целый токен", () => {
    const tail = "seed" + "QwertyuiopAsdfghjklZxcvbnm".repeat(2);
    expect(maskText(`bad ${GH.slice(0, 12)}\x1b[31m${tail}: x`)).toBe("bad [redacted]: x");
  });
});

// ── P7-08b, условие входа 3: буквы разорванного токена перед именем поля — хвост токена, а не начало имени. ──
describe("P7-08b: хвост разорванного токена перед key: и token: скрывается", () => {
  const TAILS = ["QzKxV", "QzKxVwJpRt", "QzKxVwJpRtMnHg"];
  it.each(["key:", "_key=", "token:", "password:", "-secret:", "Token=", "Key:"])("перед %s", (field) => {
    for (const code of ["\x1b[31m", "\\033[0m"]) {
      for (const tail of TAILS) {
        const out = maskText(`bad ${GH}${code}${tail}${field} x`);
        expect(out, `${code} ${tail}`).not.toContain(tail.slice(0, 5));
        expect(out, `${code} ${tail}`).toMatch(/^bad \[redacted\][_-]?(key|token|password|secret|Token|Key)[:=] x$/);
      }
    }
  });

  it.each(["password", "x-api-key", "api_key", "apiKey", "accessToken", "access_token", "privateKey", "client_secret", "db_password", "webhook_url"])(
    "настоящее имя за целым токеном остаётся: %s", (name) => {
      expect(maskText(`${GH}\x1b[0m${name}=v`)).toBe(`[redacted]\x1b[0m${name}=v`);
    });
});

describe("P7-08b: ключ AWS, приклеенный к имени поля", () => {
  const key = "AK" + "IA" + "QZKXVWJYPRTMNHGF";
  const torn = `${key.slice(0, 1)}\u001b[31m${key.slice(1)}`;

  it.each(["password: 1", "token=x", "secret: y"])("вплотную перед «%s» — ключ скрыт, имя поля цело", (field) => {
    expect(maskText(`${key}${field}`)).toBe(`[redacted]${field}`);
    expect(maskText(`${torn}${field}`)).toBe(`[redacted]${field}`);
  });

  it.each([`${key}passwordless`, `${key}abc: 1`, `${key}X`, `${key}7password`])("прочее продолжение — как прежде, часть другого слова: %s", (text) => {
    expect(maskText(text)).toBe(text);
  });
});
