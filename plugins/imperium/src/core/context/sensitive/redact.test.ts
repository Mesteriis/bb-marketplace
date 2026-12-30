import { describe, expect, it, vi } from "vitest";
import { PARTS, WHOLE_WORDS } from "../../storage/sensitive-names.ts";
// @ts-expect-error — `?raw` отдаёт текст соседнего модуля ядра; Node-модули в `src/core` запрещены.
import redactSource from "./redact.ts?raw";
import { expectLinearGrowth, filled, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { isSensitiveKey, redactArgv, redactRecord, redactText, redactUrl } from "./redact.ts";
import { maskText } from "./scan.ts";

const C1 = "SECRET-CANARY-1";
const C2 = "SECRET-CANARY-2";
const C3 = "SECRET-CANARY-3";
const GH = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz";

describe("isSensitiveKey: список запрещённых ключей", () => {
  it.each(["password", "PASSWORD", "apiKey", "api_key", "authorization", "cookie", "secret", "token"])(
    "ключ %s чувствительный",
    (key) => {
      expect(isSensitiveKey(key)).toBe(true);
    },
  );

  it.each(["title", "count", "status"])("ключ %s не чувствительный", (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });
});

describe("redactText: значения и находки вымарываются (проверка 1)", () => {
  it("зарегистрированное значение заменяется [redacted]", () => {
    expect(redactText(`say ${C1} now`, [C1])).toBe("say [redacted] now");
  });

  it("токен формата ghp_ вымарывается даже без зарегистрированного значения", () => {
    expect(redactText(`x ${GH}`, [])).toBe("x [redacted]");
  });
});

describe("redactArgv и redactUrl: argv и URL не содержат значений (проверка 1)", () => {
  it("значение отдельным аргументом и в форме --key=value вымарывается", () => {
    expect(redactArgv(["run", "--token", C2], [C2])).toEqual(["run", "--token", "[redacted]"]);
    expect(redactArgv([`--token=${C2}`], [C2])).toEqual(["--token=[redacted]"]);
  });

  it("значение в параметре URL вымарывается, остальные параметры сохраняются", () => {
    expect(redactUrl(`https://x.example/p?k=${C3}&v=1`, [C3])).toBe("https://x.example/p?k=[redacted]&v=1");
  });
});

describe("redactRecord: запись и экспорт (проверка 1, негативная)", () => {
  it("значение из запрещённого ключа редактируется до записи, включая вложенные объекты и списки", () => {
    const input = { password: "pw", title: "ok", nested: { token: "t", note: C1 }, list: [{ cookie: "c" }] };
    expect(redactRecord(input, [C1])).toEqual({
      password: "[redacted]",
      title: "ok",
      nested: { token: "[redacted]", note: "[redacted]" },
      list: [{ cookie: "[redacted]" }],
    });
  });

  it("числа и булевы значения не меняются", () => {
    expect(redactRecord({ count: 3, ok: true }, [])).toEqual({ count: 3, ok: true });
  });

  it("контрольные значения SECRET-CANARY-1…3 не видны ни в тексте модели, ни в argv, URL, экспорте и логе (A49)", () => {
    const values = [C1, C2, C3];
    const message = redactText(`context ${C1}`, values);
    const argv = redactArgv(["tool", "--password", C2], values).join(" ");
    const url = redactUrl(`https://x.example/?k=${C3}`, values);
    const exported = JSON.stringify(redactRecord({ env: { a: C1, b: C2 }, note: C3 }, values));
    for (const out of [message, argv, url, exported]) {
      for (const canary of values) expect(out).not.toContain(canary);
    }
    expect(message).toBe("context [redacted]");
    expect(argv).toBe("tool --password [redacted]");
    expect(url).toBe("https://x.example/?k=[redacted]");
  });
});

// ── T1183: таблица «форма записи значения → обязано маскироваться / обязано не трогаться» (P7-08, threat-model §4.6) ──
const M = "[redacted]";
const P = "p@ss w0rd/1"; // выдуманное значение с пробелом и знаками
const Q = 'qu"ote\\back'; // кавычка и обратная черта
const L = "line-one\nline-two";

describe("зарегистрированное значение в любой записи вымарывается", () => {
  it.each([
    ["V1 как есть", ["CANARY-9"], "a CANARY-9 b", `a ${M} b`],
    ["V2 внутри слова и после _", ["CANARY-9"], "x_CANARY-9y", `x_${M}y`],
    ["V3 все вхождения", ["CANARY-9"], "CANARY-9/CANARY-9", `${M}/${M}`],
    ["V4 частичное пересечение", ["alpha-CANARY", "CANARY-omega-tail"], "<alpha-CANARY-omega-tail>", `<${M}>`],
    ["V5 короткое начинается раньше длинного", ["abcd", "cdefgh"], "<abcdefgh>", `<${M}>`],
    ["V6 короткое внутри длинного", ["bc", "abcd"], "<abcd>", `<${M}>`],
    ["V7 самоперекрытие", ["abab"], "<ababab>", `<${M}>`],
    ["V8 знаки регулярных выражений", ["p@ss.w(or)d+*?^${}[]|\\z"], "<p@ss.w(or)d+*?^${}[]|\\z>", `<${M}>`],
    ["V8b точка не любой знак", ["a.c"], "abc a.c", `abc ${M}`],
    ["V11 экранирование JSON", [Q], '{"note":"qu\\"ote\\\\back"}', `{"note":"${M}"}`],
    ["V12 перевод строки в JSON", [L], '{"note":"line-one\\nline-two"}', `{"note":"${M}"}`],
    ["V13 запись \\uXXXX", ["CANARY"], "x \\u0043ANARY y", `x ${M} y`],
    ["V14 percent заглавными", [P], "v=p%40ss%20w0rd%2F1&n=1", `v=${M}&n=1`],
    ["V15 percent строчными", [P], "/p%40ss%20w0rd%2f1/x", `/${M}/x`],
    ["V16 percent частично", [P], "<p@ss%20w0rd/1>", `<${M}>`],
    ["V17 form: + вместо пробела", [P], "q=p%40ss+w0rd%2F1", `q=${M}`],
    ["V18 двойное кодирование", [P], "u=p%2540ss%2520w0rd%252F1", `u=${M}`],
    ["V19 значение из файла с переводом строки в конце", ["CANARY-9\n"], "a CANARY-9 b", `a ${M} b`],
    ["V20 CRLF в значении, LF в тексте", ["one\r\ntwo"], "<one\ntwo>", `<${M}>`],
    ["V21 кириллица в percent", ["пароль"], "v=%D0%BF%D0%B0%D1%80%D0%BE%D0%BB%D1%8C!", `v=${M}!`],
    ["V22 percent внутри JSON", [P], '["p%40ss%20w0rd%2F1"]', `["${M}"]`],
  ])("%s", (_name, values, input, expected) => {
    expect(redactText(input, values as string[])).toBe(expected);
  });

  it.each([
    ["N1 нет вхождений", ["CANARY-9"], "обычный текст 100% \\n"],
    ["N2 пустое и пробельное значение игнорируются", ["", "   "], "a   b"],
    ["N3 отметка не портится коротким значением", ["act"], "[redacted]"],
    ["N4 префикс ссылки не портится", ["cred"], "credential_ref:db-main"],
  ])("%s — не трогается", (_name, values, input) => {
    expect(redactText(input, values as string[])).toBe(input);
  });

  it("повторный проход ничего не меняет (значение входит в отметку)", () => {
    const once = redactText("redact me", ["redact"]);
    expect(once).toBe(`${M} me`);
    expect(redactText(once, ["redact"])).toBe(`${M} me`);
  });

  it("по результату нельзя узнать длину значения", () => {
    expect(redactText("<abc>", ["abc"])).toBe(`<${M}>`);
    expect(redactText(`<${"k".repeat(5000)}>`, ["k".repeat(5000)])).toBe(`<${M}>`);
  });

  it.each([32_768, 1_048_576])("V9/V10 значение из %i знаков вымарывается без исключения", (n) => {
    const value = "Zq9+".repeat(n / 4);
    expect(redactText(`a ${value} b`, [value])).toBe(`a ${M} b`);
    expect(redactRecord({ note: value }, [value])).toEqual({ note: M });
    expect(redactRecord({ note: "clean" }, [value])).toEqual({ note: "clean" });
  });
});

describe("`stage_key` — открытое поле конвейера (К10)", () => {
  it("ровно это имя остаётся читаемым: по нему окно ставит ошибку у стадии", () => {
    expect(isSensitiveKey("stage_key")).toBe(false);
    expect(redactRecord({ issues: [{ stage_key: "dev-build", field: "parallel" }] }, [])).toEqual({ issues: [{ stage_key: "dev-build", field: "parallel" }] });
  });

  it.each(["STAGE_KEY", "stage-key", "staging_key", "stage_api_key", "stage_secret_key", "my_stage_key"])("«%s» по-прежнему секрет", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });
});

describe("имя поля: чувствительные и нет", () => {
  it.each([
    "passwd", "passphrase", "pwd", "db_pass", "client_secret", "clientSecret", "accessToken", "refresh_token",
    "x-api-key", "X-Api-Key", "x_api_key", "api-key", "APIKey", "privateKey", "private-key", "private_key", "accessKey",
    "access_key", "Proxy-Authorization", "Set-Cookie", "credential", "credentials", "signing_key", "node_key", "mnemonic",
    "auth", "access_tokens", "token_value",
  ])("%s — значение вымарывается", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect(redactRecord({ [key]: "CANARY-9" }, [])).toEqual({ [key]: M });
  });

  it.each([
    "credential_ref", "credentialRef", "input_tokens", "output_tokens", "usedTokens", "contextWindowTokens", "max_tokens",
    "tokenCount", "tokensUsed", "token_limit", "public_key", "idempotency_key", "dedupe_key", "key_fingerprint", "author",
    "passed", "bypass",
  ])("%s — имя не секретное", (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });

  it("счётчики и ссылки остаются в записи", () => {
    const record = {
      input_tokens: 1200,
      output_tokens: "34",
      tokenCount: 0,
      contextWindowTokens: null,
      tokensUsed: { input: 5, cached: [1, 2] },
      credential_ref: "credential_ref:db-main",
      credentialRef: null,
      password: "credential_ref:db-main",
      hasToken: true,
    };
    expect(redactRecord(record, [])).toEqual(record);
  });

  it.each([
    ["счётчик с нечисловой строкой", { input_tokens: "CANARY-9" }, { input_tokens: M }],
    ["список под access_tokens", { access_tokens: ["CANARY-9"] }, { access_tokens: M }],
    ["число под token", { token: 123456 }, { token: M }],
    ["не ссылка под credential_ref", { credential_ref: "CANARY-9" }, { credential_ref: M }],
    ["зарегистрированное значение внутри ссылки", { credential_ref: "credential_ref:hunter2" }, { credential_ref: "credential_ref:[redacted]" }],
    ["пара name/value", { name: "x-api-key", value: "CANARY-9" }, { name: "x-api-key", value: M }],
    ["пара key/value", { key: "password", value: "CANARY-9" }, { key: "password", value: M }],
    ["кортеж заголовка", { h: [["Authorization", "CANARY-9"]] }, { h: [["Authorization", M]] }],
  ])("%s", (_name, input, expected) => {
    expect(redactRecord(input, ["hunter2"])).toEqual(expected);
  });
});

describe("текст без регистрации: список ключей и шаблоны", () => {
  it.each([
    ["K1 ключ=значение", "a password=CANARY-9 b", `a password=${M}`],
    ["K2 кавычки с пробелом", 'password = "CAN ARY" b', `password = "${M}" b`],
    ["K3 JSON", '{"password":"CANARY-9","n":1}', `{"password":"${M}","n":1}`],
    ["K4 JSON внутри строки JSON", '{\\"password\\":\\"CANARY-9\\"}', `{\\"password\\":\\"${M}\\"}`],
    ["K5 одинарные кавычки", "api_key='CANARY-9'", `api_key='${M}'`],
    ["K6 кавычка внутри значения", '{"token":"CAN\\"ARY"}', `{"token":"${M}"}`],
    ["K7 незакрытая кавычка", 'token="CAN ARY tail\nnext', `token="${M}\nnext`],
    ["K8 через двоеточие с пробелами — до конца строки", "passphrase: one two three\nok", `passphrase: ${M}\nok`],
    ["K9 Authorization", "Authorization: Bearer CANARY-9 tail\nx", `Authorization: ${M}\nx`],
    ["K10 Cookie", "Cookie: a=CANARY; b=ARY", `Cookie: ${M}`],
    ["K11 x-api-key", "x-api-key: CANARY-9", `x-api-key: ${M}`],
    ["K12 флаг с пробелом", "run --password CANARY-9 -v", `run --password ${M} -v`],
    ["K13 флаг с =", "--token=CANARY-9", `--token=${M}`],
    ["K14 переменная окружения", "GITHUB_TOKEN=CANARY-9 make", `GITHUB_TOKEN=${M}`],
    ["K15 Bearer без заголовка", "sent Bearer abcdEFGH1234.zz ok", `sent Bearer ${M} ok`],
    ["K16 ключ и = в percent", "password%3DCANARY-9", `password%3D${M}`],
    ["K17 пароль со знаками ; и #", "password=CA;NA#RY end", `password=${M}`],
    ["K18 не ссылка после credential_ref=", "credential_ref=CANARY-9", `credential_ref=${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    "input_tokens=100 output_tokens: 7",
    "max_tokens: 4096",
    "run --max-tokens 100",
    '{"input_tokens":12,"tokenCount":3}',
    "password=[redacted]",
    "token=credential_ref:db-main, ok",
    "use credential_ref:db-main now",
    '{"credential_ref":"credential_ref:db-main"}',
    "title: hello, status=ok",
    "the token is required",
    "Bearer short",
    "path src/core/i18n/keys/application.ts:12",
  ])("%j — не трогается", (input) => {
    expect(redactText(input, [])).toBe(input);
  });
});

describe("argv", () => {
  it.each([
    ["значение следом за флагом", ["run", "--password", "CANARY-9"], ["run", "--password", M]],
    ["флаг api-key", ["--api-key", "CANARY-9", "-v"], ["--api-key", M, "-v"]],
    ["заголовок одним аргументом", ["-H", "Authorization: Bearer CANARY-9"], ["-H", `Authorization: ${M}`]],
    ["переменная", ["env", "TOKEN=CANARY-9"], ["env", `TOKEN=${M}`]],
    ["счётчик не трогается", ["--max-tokens", "100"], ["--max-tokens", "100"]],
    ["ссылка не трогается", ["--token", "credential_ref:db-main"], ["--token", "credential_ref:db-main"]],
    ["обычный флаг не трогается", ["--title", "report"], ["--title", "report"]],
  ])("%s", (_name, argv, expected) => {
    expect(redactArgv(argv, [])).toEqual(expected);
  });
});

describe("URL", () => {
  it.each([
    ["U1 userinfo с паролем", "https://bob:CANARY-9@host.example/p", `https://${M}@host.example/p`],
    ["U2 userinfo из одного токена", "https://CANARY-9@host.example", `https://${M}@host.example`],
    ["U3 DSN", "postgres://bob:pa%40ss@db:5432/x", `postgres://${M}@db:5432/x`],
    ["U4 access_token в запросе", "https://h/p?access_token=CANARY-9&v=1", `https://h/p?access_token=${M}&v=1`],
    ["U5 key в запросе", "https://h/p?key=CANARY-9&v=1", `https://h/p?key=${M}&v=1`],
    ["U6 sig в запросе", "https://h/p?v=1&sig=CANARY-9", `https://h/p?v=1&sig=${M}`],
    ["U7 фрагмент", "https://h/p#access_token=CANARY-9&s=2", `https://h/p#access_token=${M}&s=2`],
    ["U8 имя параметра в percent", "https://h/p?access%5Ftoken=CANARY-9", `https://h/p?access%5Ftoken=${M}`],
    ["U9 # в значении — percent", "https://h/p?password=a%23b&v=1", `https://h/p?password=${M}&v=1`],
  ])("%s", (_name, input, expected) => {
    expect(redactUrl(input, [])).toBe(expected);
  });

  it("U10 зарегистрированный пароль в userinfo и в пути в percent", () => {
    expect(redactUrl("https://u:p%40ss%20w0rd%2F1@h/p%40ss%20w0rd%2F1", [P])).toBe(`https://${M}@h/${M}`);
  });

  it.each(["https://host.example:8080/a@b?v=1&page=2", "https://h/p?monkey=1#top", "mail bob at host"])(
    "%s — не трогается",
    (input) => {
      expect(redactUrl(input, [])).toBe(input);
    },
  );
});

describe("redactRecord: особые типы", () => {
  it("Date сохраняется строкой ISO, недействительная дата — null", () => {
    expect(redactRecord({ at: new Date("2026-01-02T03:04:05Z"), bad: new Date("x") }, [])).toEqual({
      at: "2026-01-02T03:04:05.000Z",
      bad: null,
    });
  });

  it("Error не пустеет: имя, сообщение, стек и причина вымарываются", () => {
    const error = new Error("boom CANARY-9", { cause: new Error("password=hidden") });
    const out = redactRecord(error, ["CANARY-9"]) as { name: string; message: string; stack: string; cause: { message: string } };
    expect(out.name).toBe("Error");
    expect(out.message).toBe(`boom ${M}`);
    expect(out.stack).toContain(`boom ${M}`);
    expect(out.stack).not.toContain("CANARY-9");
    expect(out.cause.message).toBe(`password=${M}`);
  });

  it("Map и Set обходятся по тем же правилам", () => {
    const input = { m: new Map<unknown, unknown>([["password", "x"], ["note", "CANARY-9"], [7, 1]]), s: new Set(["CANARY-9"]) };
    expect(redactRecord(input, ["CANARY-9"])).toEqual({ m: { password: M, note: M, "7": 1 }, s: [M] });
  });

  it.each([
    ["Uint8Array", new Uint8Array([67, 65, 78])],
    ["ArrayBuffer", new ArrayBuffer(3)],
    ["DataView", new DataView(new ArrayBuffer(3))],
    ["Uint16Array", new Uint16Array([1, 2])],
  ])("%s заменяется целиком: ни байтов, ни длины", (_name, bytes) => {
    expect(redactRecord({ b: bytes }, [])).toEqual({ b: M });
  });

  it("цикл не бросает исключение; общий объект без цикла сохраняется", () => {
    const shared = { a: 1 };
    const node: Record<string, unknown> = { x: shared, y: shared };
    node.self = node;
    expect(redactRecord(node, [])).toEqual({ x: { a: 1 }, y: { a: 1 }, self: "[circular]" });
  });

  it("очень глубокая запись не бросает исключение и не выдаёт значение", () => {
    let deep: unknown = "CANARY-9";
    for (let i = 0; i < 100_000; i++) deep = [deep];
    const out = JSON.stringify(redactRecord(deep, ["CANARY-9"]));
    expect(out).not.toContain("CANARY-9");
    expect(out).toContain(M);
  });

  it("значение в имени ключа вымарывается, совпавшие имена не теряют записи", () => {
    expect(redactRecord({ "CANARY-9": 1, "CANARY-8": 2 }, ["CANARY-9", "CANARY-8"])).toEqual({ [M]: 1, [`${M} (2)`]: 2 });
  });

  it("зарегистрированное значение числом вымарывается", () => {
    expect(redactRecord({ pin: 9137513, big: 9137513n, n: 5 }, ["9137513"])).toEqual({ pin: M, big: M, n: 5 });
  });

  it("ключ __proto__ остаётся обычным ключом и очищается", () => {
    const out = redactRecord(JSON.parse('{"__proto__":{"note":"CANARY-9"}}'), ["CANARY-9"]);
    expect(JSON.stringify(out)).toBe(`{"__proto__":{"note":"${M}"}}`);
  });

  it("toJSON очищается; сбой toJSON и геттера даёт отметку", () => {
    const input = {
      url: { toJSON: () => "https://u:CANARY-9@h" },
      bad: { toJSON: () => { throw new Error("no"); } },
      get g(): string { throw new Error("no"); },
      f: () => "CANARY-9",
      s: Symbol("CANARY-9"),
      u: undefined,
    };
    expect(redactRecord(input, [])).toEqual({ url: `https://${M}@h`, bad: M, g: M, f: M, s: M, u: undefined });
  });

  it("исходная запись не меняется", () => {
    const input = { password: "pw", list: ["CANARY-9"] };
    redactRecord(input, ["CANARY-9"]);
    expect(input).toEqual({ password: "pw", list: ["CANARY-9"] });
  });
});

describe("время растёт линейно: катастрофического возврата нет", () => {
  it.each([
    "a", "A", "Ab", "a.", "a ", "%", "%25", "%41", "\\", "\\\\n", "password=", "password ", 'password="', "password:",
    "max_tokens=", "://", "://a@", "@", "-----BEGIN ", "-----BEGIN A", "-----", "ghp_", "github_pat_", "Bearer ", "?key=", "[redacted]",
  ])("повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, ["CANARY-9", "a".repeat(64) + "b"]);
    });
  });

  // Значение растёт вместе с текстом: квадратичный поиск квадратичен по длине значения.
  it("длинное периодическое значение в таком же тексте", { timeout: HANG_MS }, () => {
    expect(redactText("a".repeat(65_536), ["a".repeat(2048)])).toBe(M);
    expectLinearGrowth((size) => {
      const [text, value] = ["a".repeat(size), "a".repeat(size / 32)];
      return () => redactText(text, [value]);
    });
  });
});

// ── T1183: дыры, найденные автором на своей реализации ──
describe("собственные пробы", () => {
  it.each([
    ["S1 хвост после отметки", "password: [redacted] CANARY-9", `password: ${M}`],
    ["S2 хвост после отметки в заголовке", "Authorization: [redacted] CANARY-9", `Authorization: ${M}`],
    ["S3 сравнение ==", 'password == "CANARY-9"', `password == "${M}"`],
    ["S4 сравнение !==", "token !== CANARY-9", `token !== ${M}`],
    ["S5 стрелка", "secret => 'CANARY-9'", `secret => '${M}'`],
    ["S6 объект под секретным именем", '{"credentials":{"a":"CANARY-9"}}', `{"credentials":${M}}`],
    ["S7 кавычка внутри слова", 'password=CAN"ARY end', `password=${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it("S8 form-кодирование значения с настоящим плюсом и пробелом", () => {
    expect(redactText("q=a%2B+b1&n=2", ["a+ b1"])).toBe(`q=${M}&n=2`);
  });

  it("S9 значение с плюсом в percent находится без замены плюсов", () => {
    expect(redactText("q=Ab+cd%3D%3D", ["Ab+cd=="])).toBe(`q=${M}`);
  });

  it.each([
    "password: [redacted] tail",
    "Authorization: Bearer abcdEFGH1234",
    "https://u:p@h/?key=v&password=x",
    'a {"token":"x","credential_ref":"raw"} --password y',
    "-----BEGIN " + "PRIVATE KEY-----\nAAAA",
  ])("S10 повторный проход ничего не меняет: %j", (input) => {
    const once = redactText(input, ["AAAA"]);
    expect(redactText(once, ["AAAA"])).toBe(once);
  });

  it.each(['password="x" ', 'token="" ', "cookie: [redacted] ", "a+b%20", "+", 'x="', "pwd == "])("S11 время: повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, ["CANARY-9"]);
    });
  });
});

// ── T1183: выжившие мутации ──
describe("границы, найденные мутациями", () => {
  it("значение с CRLF и переводом строки в конце находится в тексте с CRLF без хвостового перевода", () => {
    expect(redactText("<one\r\ntwo>", ["one\r\ntwo\r\n"])).toBe(`<${M}>`);
  });

  it.each([
    ["Cookie без пробела после двоеточия", "Cookie:a=CANARY; b=ARY", `Cookie:${M}`],
    ["authorization через =", "authorization=Token CAN ARY", `authorization=${M}`],
  ])("%s — значение заголовка до конца строки", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it("глубина записи ограничена: результат можно сериализовать, он короткий", () => {
    let deep: unknown = "x";
    for (let i = 0; i < 1000; i++) deep = [deep];
    expect(JSON.stringify(redactRecord(deep, []))).toBe(`${"[".repeat(200)}"${M}"${"]".repeat(200)}`);
  });

  // Наивный поиск с каждой следующей позиции здесь тратит секунды на МиБ: нужен шаг по периоду значения.
  it("длинное значение, почти совпадающее по всему тексту, ищется за линейное время", { timeout: HANG_MS }, () => {
    expect(redactText(`${"a".repeat(4096)}b`.repeat(16), ["a".repeat(4096)])).toBe(`${M}b`.repeat(16));
    // Значение растёт вместе с текстом: шестнадцать повторов «значение и ещё один знак».
    expectLinearGrowth((size) => {
      const value = "a".repeat(size / 16);
      const text = `${value}b`.repeat(16);
      return () => redactText(text, [value]);
    });
  });
});

// ── T1183-r2: пробы ревью T1187. Имя известно — от значения не остаётся ничего. ──
const X = "Zq7canaryVal9"; // выдуманное значение, не зарегистрировано
const Y = "tailPart8";

describe("r2 H1: значение под известным именем вымарывается целиком", () => {
  it.each([
    ["удвоенная кавычка YAML/SQL", `password: 'ab''${Y}'`, `password: '${M}'`],
    ["склейка после кавычек", `password="ab"${Y} end`, `password="${M} end`],
    ["склейка shell с обратной чертой", `password='ab'\\''${Y}' end`, `password='${M}' end`],
    ["перевод строки внутри кавычек", `password="ab\n${Y}" end`, `password="${M}" end`],
    ["обратные кавычки", `password=\`ab ${Y}\` end`, `password=\`${M}\` end`],
    ["тройные кавычки", `password = """ab ${Y}"""`, `password = "${M}"`],
    ["& вне адреса", `password=ab&${Y} end`, `password=${M}`],
    ["JSON: массив в несколько строк", `{"passwords": [\n  "${X}"\n], "n": 1}`, `{"passwords": ${M}, "n": 1}`],
    ["JSON: объект в несколько строк", `{"credentials": {\n  "user": "${X}"\n}, "n": 1}`, `{"credentials": ${M}, "n": 1}`],
    ["JSON: значение на следующей строке", `"password":\n  "${X}"`, `"password":\n  "${M}"`],
    ["незакрытая структура — до конца текста", `"secrets": [\n "${X}",\n "${Y}"`, `"secrets": ${M}`],
    ["скобка внутри строки структуры", `"secrets": ["a]", "${X}"] ok`, `"secrets": ${M} ok`],
    ["перенос строки после флага", `--password \\\n ${X}`, `--password \\\n ${M}`],
    ["неразрывный пробел после двоеточия", `password:\u00a0${X}`, `password:\u00a0${M}`],
    ["имя в квадратных скобках", `user[password]=${X}`, `user[password]=${M}`],
    ["пустые скобки после имени", `password[]=${X}`, `password[]=${M}`],
    ["стрелка ->", `password -> ${X}`, `password -> ${M}`],
    ["Bearer из 7 знаков", "Bearer abc1234", `Bearer ${M}`],
    ["Basic в тексте", "sent Basic dXNlcjpwYXNzd29yZA== ok", `sent Basic ${M} ok`],
    ["пароль адреса с /", `postgres://u:pa/${Y}@h/db`, `postgres://${M}@h/db`],
    ["пароль адреса с #", `postgres://u:pa#${Y}@h/db`, `postgres://${M}@h/db`],
    ["пароль адреса с ? и @", `postgres://u:p@s?${Y}@h/db`, `postgres://${M}@h/db`],
    ["пароль адреса: цифры и /", `redis://u:12/${Y}@h`, `redis://${M}@h`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    "http://localhost:5173/@vite/client",
    "http://127.0.0.1:8080/@x",
    "http://[::1]:80/@x",
    "https://registry.npmjs.org/@scope/pkg",
    "https://h/p?email=a@b",
  ])("%s — @ в пути, не трогается", (input) => {
    expect(redactText(input, [])).toBe(input);
  });
});

describe("r2 M1: заголовки и пары «имя — значение»", () => {
  it.each([
    ["плоский список rawHeaders", ["Accept", "x", "X-Api-Key", X], ["Accept", "x", "X-Api-Key", M]],
    ["Cookie в rawHeaders", { rawHeaders: ["Host", "h", "Cookie", `s=${X}`] }, { rawHeaders: ["Host", "h", "Cookie", M] }],
    ["header/values", { header: "Authorization", values: [X] }, { header: "Authorization", values: M }],
    ["k/v", { k: "password", v: X }, { k: "password", v: M }],
    ["name/content", { name: "password", content: X }, { name: "password", content: M }],
    ["field/old/new", { field: "password", old: X, new: Y }, { field: "password", old: M, new: M }],
    ["Buffer.toJSON", { d: { type: "Buffer", data: [67, 65] } }, { d: { type: "Buffer", data: M } }],
  ])("%s", (_name, input, expected) => {
    expect(redactRecord(input, [])).toEqual(expected);
  });

  it.each([
    ["name/value в тексте JSON", `{"name":"API_KEY","value":"${X}"}`, `{"name":"API_KEY","value":"${M}"}`],
    ["список окружения", `[{"key":"DB_PASSWORD","value":"${X}"}]`, `[{"key":"DB_PASSWORD","value":"${M}"}]`],
    ["вывод объекта без кавычек у имён", `{ name: 'password', value: '${X}' }`, `{ name: 'password', value: '${M}' }`],
    ["плоский список в тексте", `["Accept","x","X-Api-Key","${X}"]`, `["Accept","x","X-Api-Key","${M}"]`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    { name: "title", value: "report" },
    { key: "page", value: "2" },
    ["Accept", "text/plain", "Host", "h"],
  ])("%j — не трогается", (input) => {
    expect(redactRecord(input, [])).toEqual(input);
    expect(redactText(JSON.stringify(input), [])).toBe(JSON.stringify(input));
  });
});

describe("r2 M2: имена полей", () => {
  it.each([
    "seed", "encryption_key", "master_key", "client_key", "sshKey", "cert_pem", "jwt", "otp", "passcode", "dsn",
    "connection_string", "bearer", "ssh_keys", "tokenizer_secret",
  ])("%s — значение вымарывается", (key) => {
    expect(redactRecord({ [key]: X }, [])).toEqual({ [key]: M });
  });

  it.each(["key", "keys", "monkey", "sort_key", "primary_key", "source_key", "message_key"])("%s — не секретное", (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });

  it("redact.ts читает общий перечень и своего не держит", () => {
    expect(redactSource as string).toMatch(/from "\.\.\/\.\.\/storage\/sensitive-names\.ts"/);
    expect(redactSource as string).not.toMatch(/"passphrase"|"certpem"/);
  });

  // Перечень общий (`storage/sensitive-names.ts`, P7-08d): всё из него и прежние имена проверки копии известны вымарыванию.
  it("все имена общего перечня и прежней проверки копии известны вымарыванию", () => {
    const old = ["secret", "private", "passw", "token", "gw_key", "api_key", "node_key", "signing_key", "credential", "seed", "mnemonic", "cert_pem", "hmac", "any_key"];
    for (const name of [...PARTS, ...WHOLE_WORDS, ...old]) expect([name, isSensitiveKey(name)]).toEqual([name, true]);
  });
});

describe("r2 M3/M4: полезные поля не вымарываются", () => {
  it.each([
    { credential_ref: "credential_ref:db-main", credential_ref_resolved_on: "node-2" },
    { credential_ref: "db-main" },
    { auth: "none" },
    { auth: { kind: "oauth", scopes: ["r"] } },
    { auth_json: null },
    { fail: 0, passed: 12 },
    { tokens_per_second: "41.7" },
    { max_tokens: "128,000" },
    { tokenizer: "o200k" },
    { secretary: "Ann" },
    { cookie_policy: "lax" },
    { token_count_source: "provider" },
    { properties: { password: { type: "string", minLength: 8 } } },
  ])("запись %j", (input) => {
    expect(redactRecord(input, [])).toEqual(input);
  });

  it.each([
    "Total tokens = 12.5k",
    'max_tokens: "128,000"',
    "Unexpected token: } in JSON at position 3",
    "Bearer authentication is used",
    "Basic internationalization support",
    "basic functionalitytests/unit",
    "auth: none",
    "auth = none",
    "if (token === null) return",
    "token: string",
    "ssh://git@github.com/o/r.git",
    "tokenizer=o200k",
    "credential_ref_resolved_on: node-2",
  ])("текст %j", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it.each([
    ["auth не из перечня", { auth: X }, { auth: M }],
    ["массив под auth", { auth: ["u", X] }, { auth: M }],
    ["пароль внутри auth", { auth: { password: X } }, { auth: { password: M } }],
    ["pass строкой", { pass: X }, { pass: M }],
    ["db_pass числом", { db_pass: 12 }, { db_pass: M }],
    ["длинное число в счётчике", { input_tokens: "1234567890123456" }, { input_tokens: M }],
    ["токены сеанса — не счётчик", { session_tokens: "123456", csrf_tokens: "123456" }, { session_tokens: M, csrf_tokens: M }],
    ["не имя ссылки", { credential_ref: "9f86d081884c7d659a2feaa0c55ad015" }, { credential_ref: M }],
    ["схема с примером значения", { password: { type: "string", default: X } }, { password: M }],
  ])("%s — вымарывается", (_name, input, expected) => {
    expect(redactRecord(input, [])).toEqual(expected);
  });

  it.each([
    ["auth=значение", `auth=${X}`, `auth=${M}`],
    ["pass=значение", `pass=${X}`, `pass=${M}`],
    ["параметр key в адресе остаётся секретным", "https://h/x?key=summary&page=2", `https://h/x?key=${M}&page=2`],
  ])("%s — вымарывается", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

describe("r2: выжившие мутации ревью", () => {
  it("errors у AggregateError вымарываются", () => {
    const out = redactRecord(new AggregateError([new Error("boom CANARY-9")], "all"), ["CANARY-9"]) as { errors: { message: string }[] };
    expect(out.errors[0]?.message).toBe(`boom ${M}`);
  });

  it.each([
    ["запись \\xNN", "x \\x43ANARY y", `x ${M} y`],
    ["три слоя percent", "p%25252541", "p%25252541"],
    ["третий слой percent", "v=%252543ANARY", `v=${M}`],
    ["битый байт — тоже знак", "CAN%FFARY", "CAN%FFARY"],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, ["CANARY"])).toBe(expected);
  });
});

// Пробы ревью, которые остаются ограничением best effort (описаны в threat-model.md §4.6). Тест держит описание
// честным: если поведение изменится, меняется и документ.
describe("r2: ограничения без зарегистрированного значения", () => {
  it.each([
    `run --password ab ${Y}`,
    `machine h login u password ${X}`,
    `<password>${X}</password>`,
    `password is ${X}`,
    `u:${X}@tcp(h:3306)/db`,
    `p\u0430ssword=${X}`,
    `password\uff1d${X}`,
    `pass\u200bword=${X}`,
    `password ?? "${X}"`,
    `| password | ${X} |`,
    `password,${X}`,
    `(password "${X}")`,
    `setPassword("${X}")`,
    `password\t${X}`,
    `name="password"\r\n\r\n${X}`,
    `Token ${X}`,
  ])("%j — не находится", (input) => {
    expect(redactText(input, [])).toContain(input.includes(X) ? X : Y);
  });

  it.each(["session_id", "pat", "pin", "signature"])("поле %s не считается секретным", (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });
});

describe("r2: ограничения для зарегистрированного значения", () => {
  const V = "pa" + X;
  it.each([
    ["удвоенный апостроф", "it's", "it''s"],
    ["восьмеричная запись", V, `\\160\\141${X}`],
    ["\\u{…}", V, `\\u{70}a${X}`],
    ["quoted-printable", "p=" + X, `p=3D${X}`],
    ["другая нормализация Unicode", "caf\u00e9", "cafe\u0301"],
    ["невидимый знак внутри", V, `p\u200ba${X}`],
    ["HTML-сущность", "a&" + X, `a&amp;${X}`],
    ["другой регистр", X, X.toUpperCase()],
    ["base64", X, "WnE3Y2FuYXJ5VmFsOQ=="],
  ])("%s — не находится", (_name, value, text) => {
    expect(redactText(text, [value])).toBe(text);
  });

  it("экранирование оболочки \\$ находится", () => {
    expect(redactText(`pa\\$\\$${X}`, [`pa$$${X}`])).toBe(M);
  });
});

describe("r2: время растёт линейно", () => {
  it.each([
    'password="\\"', "password=[", "password={[", "token=(", 'name:"password",value:', '"password",', "://u:p/", "://@",
    'password=a"', "password='a''", "k:", "password: \n", 'password="x"y',
    // Значения, которые остаются в тексте: их разбор не пропускает следующие совпадения.
    "max_tokens=1 ", "input_tokens: 1, ", "credential_ref=db-main ", "password=null ",
  ])("повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, ["CANARY-9"]);
    });
  });
});

describe("r2: повторный проход после маскирования структуры", () => {
  it.each([
    "a?key={://u:p@h}: tail",
    "password={x}: tail",
    "password={x}> tail",
    'password={x}" tail',
    "token=[x]. tail",
  ])("%j", (input) => {
    const once = redactText(input, []);
    expect(redactText(once, [])).toBe(once);
  });

  it("отметка с приклеенным остатком вымарывается", () => {
    expect(redactText(`password=[redacted]:${X} end`, [])).toBe(`password=${M}`);
  });
});

describe("r2: остальные пробы ревью — ограничения и принятые ложные срабатывания", () => {
  it.each([
    `\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44=${X}`,
    "t ey" + "J" + "hbGciOiJIUzI1NiJ9.ey" + "J" + `zdWIiOiIxIn0.${X}`,
  ])("%j — не находится", (input) => {
    expect(redactText(input, [])).toContain(X);
  });

  it.each([
    ["апостроф в оболочке", "it's", "it'\\''s"],
    ["ANSI-цвет внутри", "pa" + X, `p\u001b[0ma${X}`],
    ["четыре слоя JSON", `a"${X}`, JSON.stringify(JSON.stringify(JSON.stringify(JSON.stringify(`a"${X}`))))],
    ["четыре слоя percent", `a/${X}`, `a%2525252F${X}`],
    ["перенос с отступом", `l1\n${X}`, `  l1\n    ${X}`],
  ])("%s — не находится", (_name, value, text) => {
    expect(redactText(text, [value])).toBe(text);
  });

  it("значение, разрезанное на две порции или две строки записи, не находится", () => {
    const [head, tail] = [X.slice(0, 6), X.slice(6)];
    expect(redactText(`a${head}`, [X]) + redactText(`${tail}b`, [X])).toBe(`a${X}b`);
    expect(redactRecord([head, tail], [X])).toEqual([head, tail]);
  });

  it.each([
    ["const token = parse(next)", `const token = ${M}`],
    ["password: z.string().min(8)", `password: ${M}`],
  ])("вызов в коде после имени вымарывается: %j", (input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

// ── T1187-qa: пять низких находок. ──
describe("qa: хвост пароля без кавычек после пробела", () => {
  it.each([
    ["пробел", `password=correct ${Y}`, `password=${M}`],
    ["несколько слов", `password=correct horse ${Y}`, `password=${M}`],
    ["двоеточие без пробела", `token:ab ${Y}`, `token:${M}`],
    ["до следующего поля", `u=bob password=ab ${Y} host=x`, `u=bob password=${M} host=x`],
    ["до флага", `password=ab ${Y} -v`, `password=${M} -v`],
    ["до имени с двоеточием", `password=ab ${Y} error: boom`, `password=${M} error: boom`],
    ["до запятой", `password=ab ${Y}, user bob`, `password=${M}, user bob`],
    ["хвост после отметки", `password=[redacted] ${Y}`, `password=${M}`],
    ["слово с двоеточием внутри — часть значения", `password=ab horse:${Y}`, `password=${M}`],
    ["внутри строки JSON", `{"cmd":"password=ab ${Y}","n":1}`, `{"cmd":"password=${M}","n":1}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    "password=null retry later",
    "auth = none for this run",
    "password=[redacted] host=x",
    "token=credential_ref:db-main, ok",
    "input_tokens=100 then more text",
  ])("%j — не трогается", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it.each([
    ["значение флага — одно слово", `run --password ab file.txt`, `run --password ${M} file.txt`],
    ["флаг с =", `--token=ab file.txt`, `--token=${M} file.txt`],
    ["параметр адреса", "get https://h/p?token=ab and wait", `get https://h/p?token=${M} and wait`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

describe("qa: идентификаторы — не значения, auth_json — описание входа", () => {
  it.each([
    "credential_id", "base_credential_id", "old_credential_id", "newCredentialId", "node_key_id", "api_key_id", "credential_ids",
  ])("%s остаётся", (key) => {
    expect(redactRecord({ [key]: "k-12" }, [])).toEqual({ [key]: "k-12" });
    expect(redactText(`${key}=k-12`, [])).toBe(`${key}=k-12`);
  });

  it.each(["secret_id", "token_id", "client_secret", "ssh_key", "sshKey", "encryption_key", "master_key", "client_key", "password_id"])(
    "%s вымарывается",
    (key) => {
      expect(redactRecord({ [key]: X }, [])).toEqual({ [key]: M });
    },
  );

  it.each([
    ["описание без секретов", '{"kind":"oauth","scopes":["r"]}', '{"kind":"oauth","scopes":["r"]}'],
    ["секрет внутри описания", `{"kind":"x","token":"${X}"}`, `{"kind":"x","token":"${M}"}`],
    ["не JSON", X, M],
  ])("auth_json: %s", (_name, value, expected) => {
    expect(redactRecord({ auth_json: value }, [])).toEqual({ auth_json: expected });
  });
});

describe("qa: перекрытие с не наименьшим периодом", () => {
  it("значение aabaa: вхождения со сдвигом 4 при периоде 3 не пропускаются", () => {
    expect(redactText("<aabaaabaa>", ["aabaa"])).toBe(`<${M}>`);
  });
});

describe("r2: границы, найденные мутациями", () => {
  it.each(["gwkey", "nodekey", "signingkey", "hmac", "mnemonic"])("слитное имя %s — значение вымарывается", (key) => {
    expect(redactRecord({ [key]: X }, [])).toEqual({ [key]: M });
  });

  it.each([
    ["после двоеточия с пробелом — вся строка, и за запятой", `password: ab, ${Y}`, `password: ${M}`],
    ["после двоеточия с пробелом — вся строка, и за соседним полем", `password: ab q=${Y}`, `password: ${M}`],
    ["заголовок с кавычками в начале — вся строка", `Cookie: "a"; b=${Y}`, `Cookie: ${M}`],
    ["заголовок со скобкой в начале — вся строка", `Cookie=[a]; b=${Y}`, `Cookie=${M}`],
    ["auth_json в тексте обходится внутри", `{"auth_json":"{\\"kind\\":\\"oauth\\"}"}`, `{"auth_json":"{\\"kind\\":\\"oauth\\"}"}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

// ── T1183-r3: находки ревью и QA T1195. ──
describe("r3 п.1: curl -u имя:пароль", () => {
  it.each([
    ["-u", `curl -u bob:${X} https://h`, `curl -u bob:${M} https://h`],
    ["--user", `curl --user bob:${X} h`, `curl --user bob:${M} h`],
    ["--user=", `curl --user=bob:${X} h`, `curl --user=bob:${M} h`],
    ["слитно", `curl -ubob:${X} h`, `curl -ubob:${M} h`],
    ["кавычки вокруг всего", `curl -u "bob:ab ${Y}" h`, `curl -u "bob:${M}" h`],
    ["кавычки вокруг пароля", `curl -u bob:'ab ${Y}' h`, `curl -u bob:'${M}' h`],
    ["ошибка Node", `Error: Command failed: curl -u bob:${X} h\nexit 1`, `Error: Command failed: curl -u bob:${M} h\nexit 1`],
    ["список текстом", `["curl","-u","bob:${X}"]`, `["curl","-u","bob:${M}"]`],
    ["имя с доменом", `curl -u DOM\\bob@h:${X} h`, `curl -u DOM\\bob@h:${M} h`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    "docker run -u 1000:1000 img",
    "sudo -u bob ls",
    "git push -u origin feature",
    "date -u +%H:%M:%SZ",
    "docker run --user 1000:1000 img",
    "curl --user-agent a:b h",
  ])("%j — не трогается", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it("список аргументов и запись", () => {
    expect(redactArgv(["curl", "-u", `bob:${X}`, "h"], [])).toEqual(["curl", "-u", `bob:${M}`, "h"]);
    expect(redactRecord({ spawnargs: ["--user", `bob:${X}`] }, [])).toEqual({ spawnargs: ["--user", `bob:${M}`] });
    expect(redactArgv(["docker", "-u", "1000:1000"], [])).toEqual(["docker", "-u", "1000:1000"]);
    expect(redactArgv(["sudo", "-u", "bob"], [])).toEqual(["sudo", "-u", "bob"]);
  });
});

describe("r3 п.2: русское имя «пароль» — как password", () => {
  it.each([
    ["двоеточие", `пароль: ${X}`, `пароль: ${M}`],
    ["равно с заглавной", `Пароль=${X}`, `Пароль=${M}`],
    ["поле JSON", `{"пароль":"${X}"}`, `{"пароль":"${M}"}`],
    ["в фразе", `вход не удался, пароль: ${X}`, `вход не удался, пароль: ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it("поле записи", () => {
    expect(redactRecord({ пароль: X }, [])).toEqual({ пароль: M });
    expect(isSensitiveKey("Пароль")).toBe(true);
  });
});

describe("r3 п.3: значение под именем pass вымарывается всегда, кроме булева и пустого", () => {
  it.each([
    [{ user: "ivan", pass: "48291357" }, { user: "ivan", pass: M }],
    [{ pass: 48291357 }, { pass: M }],
    [{ pass: 12, fail: 0 }, { pass: M, fail: 0 }],
    [{ pass: true }, { pass: true }],
    [{ pass: false }, { pass: false }],
    [{ pass: "" }, { pass: "" }],
    [{ pass: null }, { pass: null }],
  ])("запись %j", (input, expected) => {
    expect(redactRecord(input, [])).toEqual(expected);
  });

  it.each([
    ["pass=48291357", `pass=${M}`],
    ["run --pass 48291357", `run --pass ${M}`],
    ["pass: 12 fail: 0", `pass: ${M}`],
    ["pass=12 fail=0", `pass=${M} fail=0`],
    ["pass=true", "pass=true"],
    ['pass=""', 'pass=""'],
  ])("текст %j", (input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

describe("r3 п.4: служебные *_key остаются", () => {
  it.each([
    "public_key", "idempotency_key", "dedupe_key", "source_key", "i18n_key", "issue_key", "task_key", "i18nKey", "issueKey", "taskKey",
  ])("%s остаётся", (key) => {
    expect(redactRecord({ [key]: "MAKOSH-123" }, [])).toEqual({ [key]: "MAKOSH-123" });
    expect(redactText(`${key}=MAKOSH-123`, [])).toBe(`${key}=MAKOSH-123`);
  });
});

describe("r3 п.5: время растёт линейно", () => {
  it.each([
    '{"name":"password","value":{"a":1,',
    '{"name":"password","value":[',
    '"password", "{',
    '"token",{',
    "password={",
    "curl -u a:",
    "-u a:'",
    "password=a 'b ",
  ])("патологический вход %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, ["Qcanary1"]);
    });
  });
});

describe("r3 п.6: вымарывание не выходит за конец строки", () => {
  const rest = "\nERROR: disk is full\nit's done";
  it.each([
    ["апостроф в начале следующего слова", `password=abc123 'tis broken${rest}`, `password=${M}${rest}`],
    ["кавычка открыта на строке", `password=abc123 "tis broken\nERROR: "x" full`, `password=${M}\nERROR: "x" full`],
    ["апостроф в конце значения — остаётся как возможная закрывающая кавычка", `password=abc123'${rest}`, `password=${M}'${rest}`],
    ["кавычка в конце значения", `password=abc123"\nERROR: "x" full`, `password=${M}"\nERROR: "x" full`],
    ["кавычка открыта, пара через две строки", 'token=abc123 "Migration\nSTEP 2 passed\nSTEP 3 passed" finished', `token=${M}\nSTEP 2 passed\nSTEP 3 passed" finished`],
    ["обратная черта в конце строки", `password=abc123 dir C:\\temp\\${rest}`, `password=${M}${rest}`],
    ["обратная черта сразу за значением", `password=abc123\\${rest}`, `password=${M}${rest}`],
    ["пара кавычке — на следующей строке после обратной черты", `password=abc123 'x\\\nit's done`, `password=${M}\nit's done`],
    ["апостроф и обратная черта в следующем слове", `password=abc123 'x\\${rest}`, `password=${M}${rest}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

describe("r3 п.6: seed — имя поля, а не заголовок списка", () => {
  it("поле seed вымарывается", () => {
    expect(redactRecord({ seed: 1188 }, [])).toEqual({ seed: M });
    expect(redactText("random seed: 1188", [])).toBe(`random seed: ${M}`);
  });

  it.each([["seed", "data"], ["Seed", "migrate"]])("соседний элемент списка после %s остаётся", (name, next) => {
    expect(redactRecord({ phases: [name, next] }, [])).toEqual({ phases: [name, next] });
    expect(redactText(`["${name}","${next}"]`, [])).toBe(`["${name}","${next}"]`);
  });
});

describe("r3 п.8: выжившие мутации ревью", () => {
  it("находок больше 4096: склейка по ходу обхода ничего не теряет", () => {
    expect(redactText("Zq7;".repeat(6000), ["Zq7"])).toBe(`${M};`.repeat(6000));
  });
});

// ── T1183-r4: слитные короткие флаги curl (QA T1196, M1). ──
describe("r4: пароль после -u, в том числе последним в группе слитных флагов", () => {
  it.each(["-u", "-su", "-sSu", "-ksu", "-fsSLu", "--user"])("curl %s имя:пароль — в тексте, списке и argv", (flag) => {
    expect(redactText(`curl ${flag} bob:${X} https://h`, [])).toBe(`curl ${flag} bob:${M} https://h`);
    expect(redactText(`["curl","${flag}","bob:${X}","h"]`, [])).toBe(`["curl","${flag}","bob:${M}","h"]`);
    expect(redactArgv(["curl", flag, `bob:${X}`, "h"], [])).toEqual(["curl", flag, `bob:${M}`, "h"]);
    expect(redactRecord({ spawnargs: [flag, `bob:${X}`] }, [])).toEqual({ spawnargs: [flag, `bob:${M}`] });
  });

  it.each([
    ["слитно с именем", `curl -subob:${X} h`, `curl -subob:${M} h`],
    ["пустое имя", `curl -u :${X} h`, `curl -u :${M} h`],
    ["пустое имя в кавычках", `curl -su ":${X}" h`, `curl -su ":${M}" h`],
    ["перенос строки после флага", `curl -u \\\n  bob:${X} h`, `curl -u \\\n  bob:${M} h`],
    ["root:root — только пароль", "docker run -u root:root img sh", `docker run -u root:${M} img sh`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it("argv: пустое имя, root:root — только пароль, следующий аргумент цел", () => {
    expect(redactArgv(["curl", "-u", `:${X}`], [])).toEqual(["curl", "-u", `:${M}`]);
    expect(redactArgv(["docker", "-u", "root:root", "img:latest"], [])).toEqual(["docker", "-u", `root:${M}`, "img:latest"]);
  });

  it.each([
    "docker run -su 1000:1000 img",
    "git push -fu origin feature",
    "node-menu:item opened",
    "ls -menu:item",
  ])("%j — не трогается", (input) => {
    expect(redactText(input, [])).toBe(input);
    expect(redactArgv(input.split(" "), [])).toEqual(input.split(" "));
  });

  it.each([";-ux", ";-sSux", "-uuuuuuuu", " -u \\\n"])("время линейно на повторе %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });
});

// ── P7-08c (D330): поле webhook_url, «имя значение» в известных командах, --proxy-user и -U. ──
const HOOK = "https://hooks.example/T0/B0/x";

describe("P7-08c (4): webhook_url вымарывается целиком", () => {
  it.each(["webhook_url", "webhookUrl", "WEBHOOK_URL", "webhook-url", "slack_webhook_url"])("поле %s", (name) => {
    expect(isSensitiveKey(name)).toBe(true);
    expect(redactRecord({ [name]: HOOK }, [])).toEqual({ [name]: M });
  });

  it.each([
    ["строка лога", `start WEBHOOK_URL=${HOOK}`, `start WEBHOOK_URL=${M}`],
    ["адрес с параметрами", `WEBHOOK_URL=${HOOK}?a=1&b=2`, `WEBHOOK_URL=${M}`],
    ["имя: значение", `webhookUrl: ${HOOK}`, `webhookUrl: ${M}`],
    ["JSON", `{"webhook_url":"${HOOK}","n":1}`, `{"webhook_url":"${M}","n":1}`],
    ["кавычки и перенос строки внутри", `webhook_url="${HOOK}\nsecond" end`, `webhook_url="${M}" end`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    { webhook_url: "" },
    { webhook_url: false },
    { webhook_enabled: true },
    { webhook_count: 3 },
  ])("запись %j — прежняя", (input) => {
    expect(redactRecord(input, [])).toEqual(input);
  });

  it.each(['WEBHOOK_URL=""', "webhook_url=false", "webhook_enabled=true webhook_count=3"])(
    "текст %j — прежний",
    (input) => {
      expect(redactText(input, [])).toBe(input);
    },
  );
});

describe("P7-08c (5): netrc — значение после password", () => {
  const H = "machine api.example.com";
  it.each([
    ["в одну строку", `${H} login bot password s3cr3t`, `${H} login bot password ${M}`],
    ["в три строки", `${H}\nlogin bot\npassword s3cr3t\n`, `${H}\nlogin bot\npassword ${M}\n`],
    ["password раньше login", `${H} password s3cr3t login bot`, `${H} password ${M} login bot`],
    ["default", "default login a password b", `default login a password ${M}`],
    ["localhost", "machine localhost login a password b", `machine localhost login a password ${M}`],
    ["отступ и CRLF", `  ${H}\r\n  login a\r\n  password s3cr3t`, `  ${H}\r\n  login a\r\n  password ${M}`],
    ["account и macdef", `${H} account x password s3cr3t macdef init`, `${H} account x password ${M} macdef init`],
    ["две записи", `${H} password one\nmachine b.example password two`, `${H} password ${M}\nmachine b.example password ${M}`],
    ["кавычки с пробелом", `${H} password "ab cd" login a`, `${H} password "${M}" login a`],
    ["значение на следующей строке", `${H} password\ns3cr3t`, `${H} password\n${M}`],
    ["строка лога с \\n в JSON", `{"file":"netrc:\\n${H} password s3cr3t"}`, `{"file":"netrc:\\n${H} password ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it("поле записи со строкой netrc", () => {
    expect(redactRecord({ file: `${H} login bot password s3cr3t` }, [])).toEqual({ file: `${H} login bot password ${M}` });
  });
});

describe("P7-08c (6): проза остаётся", () => {
  it.each([
    "The default timeout is 30 s. Click password reset",
    "default timeout is 30 s. Click password reset",
    "По default включено. Введите password ещё раз",
    "machine 10.0.0.5 недоступен\n\nПроверьте сеть.\n\npassword reset",
    "The default login page password reset",
    "  The machine api.example.com login bot password reset",
    "password reset",
    "Забыли password? Нажмите «reset»",
    "machine learning login page password reset",
    "the password field is required",
    "token limit 5",
    "--token-limit 5",
    "machine api.example.com password",
    "machine api.example.com login bot\nsome other text password reset",
  ])("%j — прежнее", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  // Значение netrc — одно слово: остаток, перенесённый на следующую строку, не захватывается (§4.6).
  it("значение, разорванное переносом строки: вымарывается первая часть", () => {
    expect(redactText("machine a.example password s3cr\n3t", [])).toBe(`machine a.example password ${M}\n3t`);
  });
});

describe("P7-08c (7): aws configure set и npm config set", () => {
  const AWS = "aws configure set";
  const KEY = "aws_secret_access_key";
  const NPM = "//registry.example/:_authToken";
  it.each([
    ["секретный ключ", `${AWS} ${KEY} abc123`, `${AWS} ${KEY} ${M}`],
    ["токен сессии и профиль", `${AWS} aws_session_token abc123 --profile p`, `${AWS} aws_session_token ${M} --profile p`],
    ["профиль до configure", `aws --profile p configure set ${KEY} abc123`, `aws --profile p configure set ${KEY} ${M}`],
    ["опция после set", `${AWS} --profile p ${KEY} abc123`, `${AWS} --profile p ${KEY} ${M}`],
    ["имя с профилем", `${AWS} profile.dev.${KEY} abc123`, `${AWS} profile.dev.${KEY} ${M}`],
    ["кавычки с пробелом", `${AWS} ${KEY} "abc 123" --profile p`, `${AWS} ${KEY} "${M}" --profile p`],
    ["перенос строки в оболочке", `${AWS} ${KEY} \\\n  abc123`, `${AWS} ${KEY} \\\n  ${M}`],
    ["команда в кавычках", `sh -c "${AWS} ${KEY} abc123" x`, `sh -c "${AWS} ${KEY} ${M}" x`],
    ["список аргументов текстом", `["aws","configure","set","${KEY}","abc123"]`, `["aws","configure","set","${KEY}","${M}"]`],
    ["npm: ключ реестра", `npm config set ${NPM} abc123`, `npm config set ${NPM} ${M}`],
    ["npm: =", "npm config set _authToken=abc123", `npm config set _authToken=${M}`],
    ["npm: ключ и = в реестре", `npm config set ${NPM}=abc123`, `npm config set ${NPM}=${M}`],
    ["npm: через пробел", "npm config set _authToken abc123", `npm config set _authToken ${M}`],
    ["npm: кавычки", `npm config set "${NPM}" "abc123"`, `npm config set "${NPM}" "${M}"`],
    ["npm: опции", `npm --global config set ${NPM} abc123 --location=user`, `npm --global config set ${NPM} ${M} --location=user`],
    ["npm: список текстом", `["npm","config","set","${NPM}","abc123"]`, `["npm","config","set","${NPM}","${M}"]`],
    ["ошибка Node", `Error: Command failed: ${AWS} ${KEY} abc123\nexit 1`, `Error: Command failed: ${AWS} ${KEY} ${M}\nexit 1`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each([
    [["aws", "configure", "set", KEY, "abc123"], ["aws", "configure", "set", KEY, M]],
    [["configure", "set", "--profile", "p", KEY, "abc123"], ["configure", "set", "--profile", "p", KEY, M]],
    [["npm", "config", "set", NPM, "abc123"], ["npm", "config", "set", NPM, M]],
    [["config", "set", "_authToken", "abc123"], ["config", "set", "_authToken", M]],
  ])("argv и spawnargs %j", (argv, expected) => {
    expect(redactArgv(argv, [])).toEqual(expected);
    expect(redactRecord({ spawnargs: argv }, [])).toEqual({ spawnargs: expected });
  });

  it.each([
    `${AWS} region eu-west-1`,
    `${AWS} output json`,
    "npm config set registry https://registry.example/",
    "npm config set fund false",
    "npm config set //registry.example/:username bob",
    "npm config set my:_authTokenHelper helper",
    "aws configure get aws_secret_access_key",
    "npm run config set things",
  ])("%j — прежнее", (input) => {
    expect(redactText(input, [])).toBe(input);
    expect(redactArgv(input.split(" "), [])).toEqual(input.split(" "));
  });
});

// Известные команды — `aws` и `npm`: чужая команда в тексте не трогается. В списке аргументов секретное имя
// поля по-прежнему скрывает следующий элемент (правило P7-08).
describe("P7-08c (7): чужая команда", () => {
  const line = "mytool configure set aws_secret_access_key abc123";
  it("текст прежний, список аргументов вымарывается по имени поля", () => {
    expect(redactText(line, [])).toBe(line);
    expect(redactRecord({ spawnargs: line.split(" ") }, [])).toEqual({ spawnargs: ["mytool", "configure", "set", "aws_secret_access_key", M] });
  });
});

describe("P7-08c (7а): --proxy-user и -U — как -u", () => {
  it.each([
    ["--proxy-user", "curl --proxy-user bob:s3cr3t https://x", `curl --proxy-user bob:${M} https://x`],
    ["--proxy-user=", "curl --proxy-user=bob:s3cr3t https://x", `curl --proxy-user=bob:${M} https://x`],
    ["-U", "curl -U bob:s3cr3t https://x", `curl -U bob:${M} https://x`],
    ["-U слитно", "curl -Ubob:s3cr3t https://x", `curl -Ubob:${M} https://x`],
    ["группа флагов", "curl -sSU bob:s3cr3t https://x", `curl -sSU bob:${M} https://x`],
    ["список текстом", '["curl","-U","bob:s3cr3t"]', `["curl","-U","bob:${M}"]`],
    ["кавычки", 'curl -U "bob:ab cd" x', `curl -U "bob:${M}" x`],
    ["перенос строки", "curl --proxy-user \\\n bob:s3cr3t x", `curl --proxy-user \\\n bob:${M} x`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });

  it.each(["-U", "--proxy-user", "-sU"])("argv и spawnargs после %s", (flag) => {
    expect(redactArgv(["curl", flag, "bob:s3cr3t", "h"], [])).toEqual(["curl", flag, `bob:${M}`, "h"]);
    expect(redactRecord({ spawnargs: [flag, "bob:s3cr3t"] }, [])).toEqual({ spawnargs: [flag, `bob:${M}`] });
  });

  it.each(["curl --proxy-user bob https://x", "psql -U postgres -d app", "docker run -U 1000:1000 img", "curl --proxy-user-agent a:b h"])(
    "%j — прежнее",
    (input) => {
      expect(redactText(input, [])).toBe(input);
      expect(redactArgv(input.split(" "), [])).toEqual(input.split(" "));
    },
  );
});

describe("P7-08c: где действуют правила и идемпотентность", () => {
  const LINES = [
    `WEBHOOK_URL=${HOOK}`,
    "machine a.example login u password s3cr3t",
    "aws configure set aws_secret_access_key abc123",
    "npm config set //r.example/:_authToken abc123",
    "curl -U bob:s3cr3t https://x",
  ];

  // Тексты поручений остаются материалом задачи: там эти три правила не применяются (P7-08b).
  it.each(LINES.slice(1))("маскировка текста пакета не трогает %j", (line) => {
    expect(maskText(line)).toBe(line);
  });

  it("токен поставщика вымарывается и в записи диагностики", () => {
    const token = "AKI" + "A" + "Q7W2".repeat(4);
    expect(redactRecord({ note: `id ${token}` }, [])).toEqual({ note: `id ${M}` });
  });

  it.each(LINES)("повторная очистка %j ничего не меняет", (line) => {
    const once = redactText(line, []);
    expect(once).not.toBe(line);
    expect(redactText(once, [])).toBe(once);
  });
});

// Проверка (9) карточки: рост не быстрее линейного по README §2.5б.
describe("P7-08c (9): время растёт линейно", () => {
  it.each(["sk-", "eyJ", "AKIA", "machine a.b ", "password "])("повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });
});

describe("P7-08c: патологические входы новых правил", () => {
  it.each([
    "machine a.b login ", "default password ", "machine a.b\n", "default login\n", "\n  ", "machine ",
    "default login default ", "aws configure set ", "aws --a=aws ", "aws -a ", "npm config set ", "npm --a=npm ",
    "npm config set a:", "-U a:", "--proxy-user ", "webhook_url=", '"aws",', "configure set aws_session_token ",
  ])("повтор %j", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });

  it("длинный список аргументов", { timeout: HANG_MS }, () => {
    expectLinearGrowth((size) => {
      const argv = Array.from({ length: size / 16 }, (_, i) => (i % 2 === 0 ? "set" : "config"));
      return () => redactArgv(argv, []);
    });
  });
});

describe("P7-08c (10): отметка на месте токена не открывает новую работу следующему проходу", () => {
  const sk = "s" + "k-" + "aB3d".repeat(9);
  it.each([
    [`_authToken=npm. ${sk}password:`],
    [`webhook_url :setpasswordnpm, ${sk}}]${sk} a.example--`],
    [`password=ab ${sk}:`],
  ])("%j", (input) => {
    const once = redactText(input, []);
    expect(redactText(once, [])).toBe(once);
  });

  it('netrc: пустое значение в кавычках не получает отметку', () => {
    const input = 'machine a.example login u password ""';
    expect(redactText(input, [])).toBe(input);
  });
});

// ── T1225-r1, QA T1239 H1: перебор вариантов разбора опций команды и начал строк. ──
// Рост по длине входа здесь слеп (он линеен, а константа огромна), поэтому проверяется рост по ЧИСЛУ опций.
const options = (count: number): string => Array(count).fill("--a").join(" ");
const command = (program: string, first: string, second: string, count: number, tail: string): string =>
  `${program} ${options(count)} ${first} ${options(count)} ${second} ${options(count)} ${tail}\n`;
const COMMAND_WORDS = [["aws", "configure", "set"], ["npm", "config", "set"]] as const;

describe("r1 H1: разбор опций команды однозначен", () => {
  it.each(COMMAND_WORDS)("%s: время растёт с числом опций не быстрее линейного", { timeout: HANG_MS }, (program, first, second) => {
    expectLinearGrowth(
      (count) => {
        const text = command(program, first, second, count, "x").repeat(40);
        return () => redactText(text, []);
      },
      { sizes: [1, 2, 4, 8] },
    );
  });

  it.each(COMMAND_WORDS)("%s: вход QA из 40 строк", { timeout: HANG_MS }, (program, first, second) => {
    const text = command(program, first, second, 8, "x").repeat(40);
    expect(redactText(text, [])).toBe(text);
  });

  it.each([
    ["aws", "configure", "set", "aws_secret_access_key"],
    ["npm", "config", "set", "_authToken"],
  ])("%s: восемь опций в каждой группе — значение всё ещё вымарывается", (program, first, second, name) => {
    expect(redactText(command(program, first, second, 8, `${name} abc123`), [])).toBe(
      command(program, first, second, 8, `${name} ${M}`),
    );
  });

  it.each(["-a", "--a", "--a-b", "--a=b", "--a b"])("опция %j узнаётся", (option) => {
    expect(redactText(`aws ${option} configure set aws_session_token abc123`, [])).toBe(
      `aws ${option} configure set aws_session_token ${M}`,
    );
  });

  it("три дефиса — не опция", () => {
    const line = "aws ---a configure set aws_session_token abc123";
    expect(redactText(line, [])).toBe(line);
  });

  // Разделители строк Юникода — не начало строки netrc: иначе каждый такой знак начинает разбор до конца текста.
  it.each(["\u2028", "\u2029", "\u2028 ", "\u0085"])("повтор %j: время растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size / 4);
      return () => redactText(text, []);
    });
  });
});

// ── T1225-r1 (ревью T1239). ──
describe("r1 (1): цветной вывод в записи диагностики", () => {
  it("текст и запись", () => {
    const token = "AKI" + "A" + "Q7W2".repeat(4);
    const line = `\x1b[32m${token}\x1b[0m`;
    expect(redactText(line, [])).toBe(`\x1b[32m${M}\x1b[0m`);
    expect(redactRecord({ stderr: line }, [])).toEqual({ stderr: `\x1b[32m${M}\x1b[0m` });
  });
});

// Итоговое правило D361/D362: имя СОДЕРЖИТ webhook_url без учёта регистра и разделителей `_ - .` и пробела.
describe("r1 (2): поле, в имени которого есть webhook_url, вымарывается целиком", () => {
  const NAMES = [
    "webhook_url", "webhookUrl", "WEBHOOK_URL", "webhook-url", "WebHookURL", "webhook_urls", "webhookURLs", "webhook.url",
    "web_hook_url", "web-hook_url", "webhook url", "slack_webhook_url", "slack_webhook_urls", "discordWebhookUrl",
    "limit_webhook_url", "last_webhook_url_error", "webhook_url_updated_at", "webhook_url_source", "webhook_url_type",
    "webhook_url_status", "webhook_url_mode", "webhook_url_policy", "webhook_url_id", "webhook_url_count",
    "webhook_urls_total", "webhook_url_ref", "webhook_url_info", "webhook_url_tokens",
  ];
  const VALUES: ReadonlyArray<readonly [string, unknown]> = [
    ["адрес", HOOK],
    ["HTTPS заглавными", "HTTPS://HOOKS.EXAMPLE/T0/B0/x"],
    ["percent", "https%3A%2F%2Fhooks.example%2FT0"],
    ["косые через черту", "https:\\/\\/hooks.example\\/T0"],
    ["без схемы", "hooks.example/T0/B0/x"],
    ["массив адресов", [HOOK, "hooks.example/T1"]],
    ["вложенный объект", { url: HOOK }],
    ["объект, похожий на схему", { type: "string", description: HOOK }],
    ["дата", "2026-12-24T10:00:00Z"],
    ["число", 7],
    ["текст ошибки с адресом", `POST ${HOOK} failed`],
    ["текст ошибки без адреса", "timeout"],
  ];
  it.each(NAMES)("%s — запись при любом значении", (name) => {
    expect(isSensitiveKey(name)).toBe(true);
    for (const [, value] of VALUES) expect(redactRecord({ [name]: value }, [])).toEqual({ [name]: M });
  });

  it.each(NAMES)("%s — в строке лога и в JSON", (name) => {
    expect(redactText(`${name}=hooks.example/T0`, [])).toBe(`${name}=${M}`);
    expect(redactText(`{"${name}":"https%3A%2F%2Fhooks.example","n":1}`, [])).toBe(`{"${name}":"${M}","n":1}`);
  });

  it("объект в тексте", () => {
    expect(redactText(`webhook_url_info={"url":"${HOOK}"} n=1`, [])).toBe(`webhook_url_info=${M} n=1`);
  });

  it("флаг и пара «имя — значение»", () => {
    expect(redactArgv(["--webhook-url", "hooks.example/T0"], [])).toEqual(["--webhook-url", M]);
    expect(redactRecord({ name: "WEBHOOK_URL", value: "hooks.example/T0" }, [])).toEqual({ name: "WEBHOOK_URL", value: M });
  });

  // Пустое и булево секрета не несут: литералы проверки (4) карточки.
  it.each(["webhook_url", "webhook_urls", "webhook_url_updated_at"])("%s: пустое и булево остаются", (name) => {
    for (const value of ["", false, true, null]) expect(redactRecord({ [name]: value }, [])).toEqual({ [name]: value });
  });

  // Ограничения правила (§4.6): другие имена и имя, разнесённое по уровням.
  it.each([
    "webhook", "hook_url", "webhook_uri", "webhook_endpoint", "incoming_webhook", "url", "webhook_id", "webhook_enabled",
    "webhook_count", "webhooks_url", "url_webhook",
  ])("%s — прежние правила", (name) => {
    expect(isSensitiveKey(name)).toBe(false);
    expect(redactRecord({ [name]: "timeout after 30s" }, [])).toEqual({ [name]: "timeout after 30s" });
  });

  it("вложенное webhook: {url} не покрывается", () => {
    expect(redactRecord({ webhook: { url: HOOK } }, [])).toEqual({ webhook: { url: HOOK } });
  });
});

describe("r1 (3): комментарий внутри записи netrc", () => {
  const H = "machine a.example";
  it.each([
    ["после узла", `${H} # prod\n  login bot password s3cr3t`, `${H} # prod\n  login bot password ${M}`],
    ["отдельными строками", `${H}\n# личный кабинет\nlogin bot\n# ниже пароль\npassword s3cr3t`, `${H}\n# личный кабинет\nlogin bot\n# ниже пароль\npassword ${M}`],
    ["после значения login", `${H} login bot # c\npassword s3cr3t`, `${H} login bot # c\npassword ${M}`],
    ["два подряд", `${H} #a\n#b\npassword s3cr3t`, `${H} #a\n#b\npassword ${M}`],
    ["после default", `default # all\n login a password b`, `default # all\n login a password ${M}`],
    ["пароль начинается с #", `${H} login a password #s3cr3t`, `${H} login a password ${M}`],
    ["комментарий между password и значением", `${H} password\n# old value\ns3cr3t`, `${H} password\n# old value\n${M}`],
    ["одно слово с # на своей строке — значение", `${H} password\n#s3cr3t`, `${H} password\n${M}`],
    ["следующая запись после комментария", `${H} # a\nmachine b.example password two`, `${H} # a\nmachine b.example password ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });

  // Мутация ревью: `machine` в начале строки на месте значения открывает следующую запись, а не читается как пароль.
  it("запись без значения не съедает начало следующей", () => {
    expect(redactText(`${H} password\nmachine b.example login u`, [])).toBe(`${H} password\nmachine b.example login u`);
  });

  it.each([`${H} #\n`, `${H} password\n#\n`, "#\n", `default #`])("повтор %j: время растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });
});

describe("r1 L3: поведение, которое не держали тесты", () => {
  it("login default посреди строки — значение, а не новая запись", () => {
    expect(redactText("machine a.b login default password s3cr3t", [])).toBe(`machine a.b login default password ${M}`);
  });

  it.each(["machine a.b password [redacted]. x", "machine a.b password [redacted], x", "machine a.b password credential_ref:db-main x"])(
    "уже заменённое значение netrc не берётся снова: %j",
    (input) => {
      expect(redactText(input, [])).toBe(input);
    },
  );

  it("три опции перед словом команды", () => {
    expect(redactText("aws --region r1 --profile p --debug configure set aws_secret_access_key abc123", [])).toBe(
      `aws --region r1 --profile p --debug configure set aws_secret_access_key ${M}`,
    );
  });

  it("в списке имя до set — не имя секрета команды", () => {
    const argv = ["//r.example/:_authToken", "keep", "config", "set"];
    expect(redactArgv(argv, [])).toEqual(argv);
  });
});

// Каждый проход открывает следующему одно звено цепочки `,"e":b`, поэтому число проходов растёт с её длиной. Предел
// держит время линейным; не сошедшийся за шесть проходов текст вымарывается весь (§4.6).
describe("r1 (4): цепочка, не сходящаяся за шесть проходов", () => {
  const key = "AKI" + "A" + "Q7W2".repeat(4);
  const chain = (links: number): string => `pass:2"":"=","e":"${key}"` + ',"e":b'.repeat(links);

  it.each([1, 4, 16])("звеньев %i — вымарывается всё, повторная очистка ничего не меняет", (links) => {
    expect(redactText(chain(links), [])).toBe(M);
    expect(redactRecord({ note: chain(links), id: "t1" }, [])).toEqual({ note: M, id: "t1" });
    expect(redactText(M, [])).toBe(M);
  });

  it("время растёт линейно по длине цепочки", { timeout: HANG_MS }, () => {
    expectLinearGrowth((size) => {
      const text = chain(size / 16);
      return () => redactText(text, []);
    });
  });
});

// ── T1225-r2 (повторное ревью T1264). ──
describe("r2 (1): строка с # и словом на месте значения netrc", () => {
  const H = "machine a.example password";
  // Первое слово такой строки вымарывалось на 6ce022f44: пароль тоже может начинаться с `#`.
  it.each([
    ["последней строкой", `${H}\n#Zq9fake word`, `${H}\n${M} word`],
    ["после login", `machine a.example login u password\n#Zq9fake word`, `machine a.example login u password\n${M} word`],
    ["дальше ключевое слово — оно не значение", `${H}\n#Zq9fake word\nlogin bot`, `${H}\n${M} word\nlogin bot`],
    ["дальше значение — вымарываются оба", `${H}\n#Zq9fake word\nZq8next`, `${H}\n${M} word\n${M}`],
    ["две такие строки", `${H}\n#a1 x\n#b2 y\ns3cr3t`, `${H}\n${M} x\n${M} y\n${M}`],
    ["одинокий # остаётся комментарием", `${H}\n# old value\ns3cr3t`, `${H}\n# old value\n${M}`],
    ["у login такая строка не трогается", `machine a.example login\n#x y\nbot password s3cr3t`, `machine a.example login\n#x y\nbot password ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });

  it.each([`${H}\n#a b\n`, `${H}\n#a b\nlogin x `, "#a b\n"])("повтор %j: время растёт линейно", { timeout: HANG_MS }, (unit) => {
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });
});

// ── T1225-r3 (А, QA T1264): сбой очистки не роняет вызов и не оставляет текст открытым. ──
const BROKEN = "zq9wertz";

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

describe("r3 (А): сбой очистки", () => {
  it("200 000 строк комментариев netrc после password", { timeout: HANG_MS }, () => {
    const text = "default password\n" + "#a b\n".repeat(200000) + `${BROKEN}\n`;
    expect(redactText(text, [])).toBe("default password\n" + `${M} b\n`.repeat(200000) + `${M}\n`);
  });

  it("строка и ссылка — отметка целиком", () => {
    expect(whileBroken("matchAll", () => redactText(`password=${BROKEN}`, []))).toBe(M);
    expect(whileBroken("matchAll", () => redactUrl(`https://a.example/?k=${BROKEN}`, []))).toBe(M);
  });

  it("список — каждый разобранный элемент отметкой", () => {
    const out = whileBroken("matchAll", () => redactArgv(["run", BROKEN], []));
    expect(out).toEqual([M, M]);
  });

  it("запись — без исходных строк и ключей", () => {
    const out = whileBroken("matchAll", () => redactRecord({ [BROKEN]: BROKEN, list: [BROKEN] }, []));
    expect(JSON.stringify(out)).not.toContain(BROKEN);
  });

  it("негодный список значений — заменяется всё", () => {
    const values = [42 as unknown as string];
    expect(redactText(`a ${BROKEN}`, values)).toBe(M);
    expect(redactArgv(["run", BROKEN], values)).toEqual([M]);
    expect(redactRecord({ a: BROKEN }, values)).toBe(M);
  });
});

// ── T1225-r3 (Б, QA T1264): длинная серия знаков конца значения не даёт квадрата. ──
describe("r3 (Б): обрезка хвостовых знаков линейна", () => {
  const INPUTS: ReadonlyArray<readonly [string, (n: number) => string, string]> = [
    ["точки с запятой и «!»", (n) => "password=" + ";".repeat(n) + "!", `password=${M}`],
    ["точки и «x»", (n) => "password: " + ".".repeat(n) + "x", `password: ${M}`],
    ["скобки в JSON", (n) => '{"password":"' + "}".repeat(n) + 'x"}', `{"password":"${M}"}`],
    ["знаки «>» и «x»", (n) => "api_key: " + ">".repeat(n) + " x", `api_key: ${M}`],
    ["запятые после адреса вебхука", (n) => "webhook_url=" + ",".repeat(n) + "!", `webhook_url=${M}`],
  ];
  it.each(INPUTS)("%s: рост по длине серии", { timeout: HANG_MS }, (_name, build, expected) => {
    expect(redactText(build(64 * 1024), [])).toBe(expected);
    expectLinearGrowth(
      (n) => {
        const text = build(n);
        return () => redactText(text, []);
      },
      { sizes: [8192, 16384, 32768, 65536] },
    );
  });

  // Слова-исключения узнаются с теми же хвостовыми знаками, что и раньше.
  it.each([
    ["token_count: 7;;;", "token_count: 7;;;"],
    ["auth: bearer)))", "auth: bearer)))"],
    ["password_ref: vault-name)))", "password_ref: vault-name)))"],
  ])("%s", (input, expected) => {
    expect(redactText(input, [])).toBe(expected);
  });
});

// ── T1225-r3 (В, QA T1264): строки-комментарии netrc перед значением пропускаются. ──
describe("r3 (В): netrc — комментарии перед значением", () => {
  const V = "zq9wertz";
  const N = "machine a.example";
  it.each([
    ["один комментарий-слово", `default password\n#old\n${V}`, `default password\n${M}\n${M}`],
    ["несколько комментариев", `default password\n# one\n#two x\n  # three\n${V}`, `default password\n# one\n${M} x\n  # three\n${M}`],
    ["пустые строки", `default password\n\n#old\n\n\n${V}\n`, `default password\n\n${M}\n\n\n${M}\n`],
    ["CRLF", `default password\r\n#old\r\n${V}\r\n`, `default password\r\n${M}\r\n${M}\r\n`],
    ["комментарий в конце строки значения", `default password ${V} # note`, `default password ${M} # note`],
    ["и комментарий перед ней", `default password\n#old\n${V} #note`, `default password\n${M}\n${M} #note`],
    ["комментарий в конце строки имени", `default password # prod db\n${V}`, `default password # prod db\n${M}`],
    ["после login", `${N} login\n#old\nbob password ${V}`, `${N} login\n#old\nbob password ${M}`],
    ["после account", `${N} account\n#old\nacme password ${V}`, `${N} account\n#old\nacme password ${M}`],
    ["login и password с комментариями", `${N}\nlogin\n#a\nbob\npassword\n#b\n#c\n${V}`, `${N}\nlogin\n#a\nbob\npassword\n${M}\n${M}\n${M}`],
    ["дальше следующая запись", `default password\n#old\n${N} password ${V}`, `default password\n${M}\n${N} password ${M}`],
    ["#слово на строке имени не обрывает разбор строки", `default login #x password ${V}`, `default login #x password ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });
});

// ── T1225-r4 (T1277): слитное имя внутри строкового значения не трогает соседние поля. ──
describe("r4: имя вебхука в прозе значения — не поле", () => {
  it.each([
    '{"msg":"webhook_url is not configured","next":1}',
    '{"msg":"webhook_url is not configured","level":"error","code":"E_CFG","task":"t1"}',
    'level=error msg="webhook_url missing" task=t1 code=7',
  ])("%j", (text) => {
    expect(redactText(text, [])).toBe(text);
  });
});

// ── T1225-r4 (T1277): после пропущенного комментария ключевое слово — не значение. ──
describe("r4: netrc — разбор после пропущенного одинокого #", () => {
  const V = "zq9wertz";
  const H = "machine a.example";
  it.each([
    ["ревью: # без значения, login, password", `${H} password #\nlogin bot\npassword ${V}`, `${H} password #\nlogin bot\npassword ${M}`],
    ["два password в одной записи", `default password #\npassword ${V}`, `default password #\npassword ${M}`],
    ["два password со значениями", `default password #\nfirst1 password ${V}`, `default password #\n${M} password ${M}`],
    ["строка-комментарий перед ключом", `default password\n# note\nlogin bot\npassword ${V}`, `default password\n# note\nlogin bot\npassword ${M}`],
    ["# без значения, затем login и снова password", `default password #\nlogin bot password ${V} account x`, `default password #\nlogin bot password ${M} account x`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });
});

// ── T1225-r4 (T1277): каждый из хвостовых знаков не мешает узнать значение-исключение. ──
describe("r4: набор хвостовых знаков", () => {
  it.each([
    "auth: basic,",
    "auth: basic;,",
    "token_count: 7:",
    "token_count: 7.",
    "auth: basic)",
    "auth: basic]",
    "auth: basic}",
    "token_count: 7>",
    'auth: basic"',
    "auth: basic'",
    "token_count: 7`",
  ])("%j остаётся как есть", (text) => {
    expect(redactText(text, [])).toBe(text);
  });
});

describe("r4: netrc — без комментария ключевое слово остаётся значением", () => {
  it.each(["login", "password", "account"])("пароль %j", (word) => {
    expect(redactText(`default password ${word}`, [])).toBe(`default password ${M}`);
  });
});

// ── P7-08d (2): имя через пробелы (пробы ревью T1268 и T1277 литералами) и стрелка у слитного имени. ──
const ADDR = "hooks." + "example/T0/zq9wertz";
const ADDRESS = `https://${ADDR}`;

describe("P7-08d (2): имя вебхука через пробелы", () => {
  it.each([
    ["T1268 второе имя в строке", `the webhook url is the new webhook url: ${ADDRESS}`, `the webhook url is the new webhook url: ${M}`],
    ["T1268 слова между именами", `webhook url x y z webhook url: ${ADDRESS}`, `webhook url x y z webhook url: ${M}`],
    ["T1268 разные написания", `webhook url a b web hook url=${ADDRESS}`, `webhook url a b web hook url=${M}`],
    ["T1277 скобка за вторым именем", `webhook url check: webhook url: {\n  "u": "${ADDR}"\n}\ntail`, `webhook url check: ${M}\ntail`],
    ["T1277 скобка", `webhook url (env=prod): {\n  "${ADDR}"\n}\ntail`, `webhook url (env=${M}\ntail`],
    ["T1277 кавычка", `webhook url (env=prod): "\n${ADDR}\n"\ntail`, `webhook url (env=${M}\ntail`],
    ["T1277 двоеточие во времени", `webhook url at 12:30: {\n${ADDR}\n}\ntail`, `webhook url at 12:${M}\ntail`],
    ["T1277 стрелка после скобок", `webhook url [id=5] -> {\n${ADDR}\n}\ntail`, `webhook url [id=${M}\ntail`],
    ["T1277 значение на следующей строке", `webhook url check: webhook url:\n  "${ADDR}"\ntail`, `webhook url check: ${M}\ntail`],
    ["равно", `Webhook URL=${ADDR}`, `Webhook URL=${M}`],
    ["стрелка через пробелы", `web hook url => ${ADDR}`, `web hook url => ${M}`],
    ["пять слов", `webhook url for the prod team A: ${ADDR}`, `webhook url for the prod team A: ${M}`],
    ["внутри строкового значения", `{"msg":"webhook url: ${ADDR}","code":"E"}`, `{"msg":"webhook url: ${M}","code":"E"}`],
    ["имя в кавычках посреди прозы", `say "webhook url" please: ${ADDR}`, `say "webhook url" please: ${M}`],
    ["апостроф в прозе — не кавычка", `webhook url: it's ${ADDR}\nnext: 'ok'`, `webhook url: ${M}\nnext: 'ok'`],
    ["ключ JSON среди полей", `{"a":1,"webhook url":"${ADDR}","n":2}`, `{"a":1,"webhook url":"${M}","n":2}`],
  ])("скрыт: %s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });

  it.each([
    '{"msg":"webhook_url is not configured","level":"error","code":"E_CFG","task":"t1"}',
    'level=error msg="webhook_url missing" task=t1 code=7',
    "src/webhook_url.ts:12:5 error TS2304",
    "at (src/webhook_url.ts:12) failed",
    '{"msg":"webhook url is not set","level":"error","code":"E"}',
    'level=error msg="webhook url missing" task=t1 code=7',
    "Configure the webhook url in settings",
    "webhook url enabled: true",
    'webhook url: ""',
    "auth->next; password->value; token->id",
  ])("без изменений: %j", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it.each([
    ["стрелка без пробелов", `webhook_url->${ADDR}`, `webhook_url->${M}`],
    ["пробел после стрелки", `webhook_url-> ${ADDR}`, `webhook_url-> ${M}`],
    ["другое написание", `webhookUrl->${ADDRESS}`, `webhookUrl->${M}`],
    ["не расположение: хвост после номера", `webhook_url.ts:12:5/${ADDR}`, `webhook_url.ts:${M}`],
    ["не расположение: нет расширения", "webhook_url:12:5", `webhook_url:${M}`],
    ["расположение с двоеточием компилятора остаётся", "src/webhook_url.ts:12:5: error", "src/webhook_url.ts:12:5: error"],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });
});

// ── P7-08d (3и): netrc — три случая, где пароль был виден. ──
describe("P7-08d (3и): netrc", () => {
  const W = "zq9" + "netrc";
  it.each([
    ["после «password #»", `default password #\nlogin password ${W}`, `default password #\nlogin password ${M}`],
    ["комментарий после login", `machine a.example login # password ${W}`, `machine a.example login # password ${M}`],
    ["пустой password, затем login bot", `default password\nlogin bot\npassword ${W}`, `default password\nlogin bot\npassword ${M}`],
  ])("%s", (_name, input, expected) => {
    expect(redactText(input, [])).toBe(expected);
    expect(redactText(expected, [])).toBe(expected);
  });
});

// ── P7-08d (3з), (7): повторы, бывшие квадратичными, и рост по каждому измерению. ──
describe("P7-08d (7): рост линеен по каждому измерению", () => {
  it.each(["auth='{", '{auth="', "auth_json='{"])("долг (з): повтор %j", { timeout: HANG_MS }, (unit) => {
    const sample = filled(unit, 1024);
    expect(redactText(sample, [])).toBe(sample);
    expectLinearGrowth((size) => {
      const text = filled(unit, size);
      return () => redactText(text, []);
    });
  });

  it.each(["webhook url ", "webhook url: {", 'webhook url: "', "webhook url:\n", 'msg="webhook url ', "webhook_url->", "default password #\n"])(
    "по длине входа: повтор %j", { timeout: HANG_MS }, (unit) => {
      expectLinearGrowth((size) => {
        const text = filled(unit, size);
        return () => redactText(text, []);
      });
    });

  it.each([
    ["значение-строка с множеством имён", (size: number) => `msg="${filled("webhook url ", size)}" x=1`],
    ["ключ в кавычках без значения", (size: number) => filled('"webhook url": true, ', size)],
    ["открытая кавычка в прозе", (size: number) => `say "${filled("webhook url ", size)}`],
  ])("по длине: %s", { timeout: HANG_MS }, (_name, build) => {
    expectLinearGrowth((size) => {
      const text = build(size);
      return () => redactText(text, []);
    });
  });

  it.each([
    ["число слов в имени", (n: number) => `web ${" ".repeat(n)}hook ${"word ".repeat(n)}url ${"word ".repeat(n)}: x\n`.repeat(400)],
    ["число вхождений имени в строке", (n: number) => `${"webhook url ".repeat(n)}: x\n`.repeat(1000)],
    ["вхождения в значениях-строках", (n: number) => `msg="${"webhook url ".repeat(n)}" x="y"\n`.repeat(1000)],
  ])("по измерению «%s»", { timeout: HANG_MS }, (_name, build) => {
    expectLinearGrowth(
      (n) => {
        const text = build(n);
        return () => redactText(text, []);
      },
      { sizes: [1, 2, 4, 8, 16, 32, 64] },
    );
  });
});

// ── P7-08d: новые правила только добавляют — прежнее скрытое не открывается. ──
describe("P7-08d: новые правила не открывают прежнее", () => {
  const W = "Zq7canaryVal9";
  const G = "gh" + "p_" + "a1B2".repeat(9);
  it.each([
    ["стрелка не съедает следующее имя", `webhookUrlx->[redacted]truetoken: ${W}`],
    ["имя после кода не приклеивается к токену", `\n${G}\x1b[0mpassword=sk- ${W}${G}auth='{`],
    ["password после account остаётся значением и ключом", `default\r\naccount password password\n\n${W}`],
    ["стрелка у вебхука перед вторым именем", `webhook_url.ts->webhook_url:12src/${W}`],
  ])("%s", (_name, input) => {
    const out = redactText(input, []);
    expect(out).not.toContain(W.slice(0, 6));
    expect(redactText(out, [])).not.toContain(W.slice(0, 6));
  });

  it("токен без кодов вокруг остаётся целиком скрытым, имя после кода — на месте", () => {
    expect(maskText(`${G}\x1b[0mpassword=x`)).toBe(`${M}\x1b[0mpassword=x`);
  });
});

// ── T1323-r1: «место в коде» — только у имени вебхука и только перед сообщением компилятора либо стеком. ──
describe("P7-08d r1: номер после имени с расширением скрывается, как прежде", () => {
  const N = "829301";
  it.each([
    [`password.js:${N}`], [`otp.js:${N}`], [`db_token.ts:${N}:5`], ["password.ts:48151623421108"], ["db.password.js:164815162342"],
    [`src/secret.tsx:${N} error`],
  ])("%s", (input) => {
    const out = redactText(input, []);
    expect(out).not.toContain(N.slice(0, 4));
    expect(out).not.toMatch(/4815|1648/);
  });

  const HOOK = "h.example/T0/B1/" + "zq9hook";
  it.each([
    `webhook_url.ts:12 https://${HOOK}`, `webhook_url.ts:12 ${HOOK}`, `webhook_url.ts:12:5: https://${HOOK}`, `webhook_url.ts:48151623421108 ${HOOK}`,
    `webhook_url.ts:12:5,https://${HOOK}`, `webhook_url.ts:12)${HOOK}`, `webhook_url.ts:12:5]'${HOOK}`,
  ])("текст после места скрыт: %j", (input) => {
    expect(redactText(input, [])).not.toContain("zq9hook");
  });

  it.each([
    "src/webhook_url.ts:12:5 error TS2304", "src/webhook_url.ts:12:5 - error TS2304: x", "at (src/webhook_url.ts:12) failed",
    "src/webhook_url.ts:12: warning", "[src/webhook_url.ts:12]", "src/webhook_url.ts:12, next", "src/webhook_url.ts:12:5", "at (src/webhook_url.ts:12:5), then",
  ])("сообщение компилятора и стек без изменений: %j", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it.each(["webhook_url.yaml:829301", "webhook_url.json:829301 error", "webhook_url.md:829301)"])("не исходник — не место в коде: %j", (input) => {
    expect(redactText(input, [])).not.toContain("8293");
  });

  it("длинный номер — не место в коде", () => {
    expect(redactText("webhook_url.ts:48151623421108", [])).not.toContain("4815");
  });
});

// ── T1323-r1: закрывающая обратная кавычка не открывает значение. ──
describe("P7-08d r1: закрывающая кавычка не уносит следующие строки", () => {
  const REST = "\n## Дальше\nобычный `код` и \"ещё\" строка\nконец";
  it.each([
    ["see `webhook url: x` then", "see `webhook url: "],
    ["поле `Webhook URL:` и `timeout`", "поле `Webhook URL:"],
    ["в поле `webhook url` = `x`", "в поле `webhook url` = "],
    ['log("webhook url: " + url);', 'log("webhook url: '],
  ])("%j", (line, kept) => {
    expect(redactText(`${line}${REST}`, [])).toBe(`${kept}${M}${REST}`);
  });

  const ADDR2 = "https://h.example/T0/" + "zq9hook";
  it.each(["`", '"'])("открывающая %s по-прежнему дочитывается до пары на следующих строках", (quote) => {
    expect(redactText(`webhook url: ${quote}\n${ADDR2}\n${quote}`, [])).not.toContain("zq9hook");
    expect(redactText(`a \`x\` webhook url: ${quote}\n${ADDR2}\n${quote}`, [])).not.toContain("zq9hook");
  });
});

// ── T1323-r1: повторы имени при «оставляемом» значении. ──
describe("P7-08d r1: вхождения с общим остатком строки читают его один раз", () => {
  it.each([
    ["остаток из отметки и скобок", (size: number) => `${filled("webhook url ", size)}: none${")".repeat(size)}`],
    ["пробелы после разделителя", (size: number) => `${filled("webhook url ", size)}:${" ".repeat(size)}`],
    ["то же внутри значения-строки", (size: number) => `x="${filled("webhook url ", size)}: none${")".repeat(size)}"`],
  ])("%s", { timeout: HANG_MS }, (_name, build) => {
    const sample = build(1024);
    expect(redactText(sample, [])).toBe(sample);
    expectLinearGrowth((size) => {
      const text = build(size);
      return () => redactText(text, []);
    });
  });
});

// ── T1323-r1: разорванный токен только добавляет скрытое: имя, проглоченное им, прежнее вымарывание видит. ──
describe("P7-08d r1: разорванный токен не открывает хвост значения соседнего имени", () => {
  const G = "gh" + "p_" + "a1B2".repeat(9);
  const TAIL = "after-zq9";
  it.each([
    `${G}\x1b[31mpassword.json=account ${TAIL}`,
    `sk-\\033[0m${"B2a1".repeat(8)}password=token: ${G}829301auth='{:${TAIL}`,
  ])("%j", (input) => {
    expect(redactText(input, [])).not.toContain("zq9");
  });
});

// Разорванный токен виден не только сканеру: вымарывание текста и записи выводит его скрытым.
describe("P7-08d r1: вымарывание скрывает разорванный токен", () => {
  const G = "gh" + "p_" + "a1B2".repeat(9);
  const split = `${G.slice(0, 8)}\x1b[31m${G.slice(8)}`;
  it("в тексте и в записи", () => {
    expect(redactText(`got ${split}: not found`, [])).toBe("got [redacted]: not found");
    expect(redactRecord({ note: `got ${split}` }, [])).toEqual({ note: "got [redacted]" });
  });
});

// ── P7-08b, условие входа 1: имя поля в терминальной раскраске узнаётся так же, как без неё. ──
const V = "Zq7Kp" + "Vx2Ln9" + "Rt4Wm8";
const ESC = "\x1b";

describe("P7-08b: имя в раскраске не прячет значение", () => {
  it.each([
    ["цвет вокруг имени", `${ESC}[1mpassword${ESC}[0m=${V}`],
    ["подсветка grep внутри имени", `DB_${ESC}[01;31mPASSWORD${ESC}[m=${V}`],
    ["цветной лог", `token${ESC}[39m: ${ESC}[32m'${V}'${ESC}[0m`],
    ["имя и значение раскрашены", `${ESC}[1mpassword${ESC}[0m=${ESC}[33m${V}${ESC}[0m`],
    ["коды записаны текстом", `\\033[1msecret\\033[0m=${V}`],
    ["код разрывает имя", `pass${ESC}[31mword=${V}`],
    ["значение разорвано кодом", `${ESC}[1mpassword${ESC}[0m=${V.slice(0, 8)}${ESC}[31m${V.slice(8)}`],
    ["заголовок окна перед именем", `${ESC}]0;build\x07password${ESC}[K=${V}`],
    ["заголовок в раскраске", `${ESC}[36mauthorization${ESC}[0m: Bearer ${V}`],
  ])("%s", (_name, input) => {
    for (const out of [redactText(input, []), (redactRecord({ m: input }, []) as { m: string }).m]) {
      expect(out).not.toContain(V.slice(0, 6));
      expect(out).not.toContain(V.slice(-6));
      expect(out).toContain("[redacted]");
    }
  });

  it("одна раскраска без чувствительного имени текст не меняет", () => {
    const line = `${ESC}[32mok${ESC}[0m name=${V} ${ESC}[1mmode${ESC}[0m: fast`;
    expect(redactText(line, [])).toBe(line);
  });

  it("раскрашенный счётчик остаётся", () => {
    const line = `${ESC}[1mtotal_tokens${ESC}[0m=12`;
    expect(redactText(line, [])).toBe(line);
  });
});

// ── P7-08b, условие входа 2: значение на следующей строке у `authorization` и `auth`. ──
describe("P7-08b: значение на следующей строке у authorization и auth скрыто", () => {
  it.each([
    ["authorization в кавычках", `authorization="\n${V}\n"\nnext=1`],
    ["authorization в апострофах", `Authorization='\r\n${V}\r\n'\nnext=1`],
    ["cookie в кавычках", `cookie="\n${V}\n"\nnext=1`],
    ["auth в фигурных скобках", `auth: {\n${V}\n}\nnext=1`],
    ["auth= в фигурных скобках", `auth={\n  ${V}\n}\nnext=1`],
    ["строка в кавычках внутри скобок", `auth: {\n  "${V}"\n}\nnext=1`],
    ["base64 с добавкой", `auth: {\n${V}==\n}\nnext=1`],
  ])("%s", (_name, input) => {
    const out = redactText(input, []);
    expect(out).not.toContain(V.slice(0, 6));
    expect(out.endsWith("\nnext=1")).toBe(true);
  });

  it.each([
    'auth: {"type":"oauth"}',
    "auth: {\n  type: oauth\n}",
    "auth: {}",
    "auth: { none }",
    "auth: {\n  mode=basic\n}",
    "auth: {[redacted]}",
  ])("карта и способ входа остаются: %j", (input) => {
    expect(redactText(input, [])).toBe(input);
  });

  it("секрет внутри карты auth скрывается по своему имени", () => {
    expect(redactText(`auth: {\n  type: oauth\n  token: ${V}\n}`, [])).toBe("auth: {\n  type: oauth\n  token: [redacted]\n}");
  });

  it.each([
    ["открытые скобки", (size: number) => filled("auth: {\n", size)],
    ["скобки с добавкой", (size: number) => filled("auth={x=", size)],
    ["длинные ряды =", (size: number) => filled(`auth={x${"=".repeat(64)} `, size)],
    ["кавычка без пары", (size: number) => filled('authorization="x ', size)],
    ["раскраска вокруг имён", (size: number) => filled(`${ESC}[1mpassword${ESC}[0m=x `, size)],
  ])("рост линеен: %s", { timeout: HANG_MS }, (_name, build) => {
    expectLinearGrowth((size) => {
      const text = build(size);
      return () => redactText(text, []);
    });
  });
});
