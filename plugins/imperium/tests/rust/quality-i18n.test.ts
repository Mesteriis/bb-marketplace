// PR-08, ADR-0013 §3, T916. Считаем реальные вызовы экспорта после самотеста.
import { afterAll, beforeAll, expect, it } from "vitest";
import { createRustCore, type RustJson } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

let calls = 0;
let core: ReturnType<typeof createRustCore>;
afterAll(() => core.dispose());
let raw: Awaited<ReturnType<typeof loadRawHost>>;
beforeAll(async () => {
  const wasm = buildCoreWasm();
  raw = await loadRawHost(wasm.bytes);
  core = createRustCore({
    artifactPath: wasm.path,
    wrapExports: (e) => ({
      ...e,
      imperium_call(...args) {
        calls++;
        return e.imperium_call(...args);
      },
    }),
  });
  await core.start();
}, 120_000);

function payload(messages: RustJson, ru: RustJson = messages) {
  return { source: { locale: "en", messages }, locales: { ru }, required_locales: ["ru"], source_locale: "en", fallbacks: {} };
}

function check(input: RustJson, error?: string) {
  const op = "quality_i18n";
  const request = JSON.stringify({ abi: 1, schema: 1, op, payload: input });
  const reply = raw.call(new TextEncoder().encode(request));
  expect(reply.status).toBe(0);
  const bytes = new TextDecoder().decode(reply.output);
  expect(bytes).not.toContain("TESTMARK");
  const envelope = JSON.parse(bytes);
  expect(envelope.ok).toBe(error === undefined);
  const before = calls;
  if (error) {
    expect(envelope.error.code).toBe(error);
    let thrown: unknown;
    try {
      core.call(op, input);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toMatchObject({ code: error });
    expect(thrown).toBeInstanceOf(Error);
    const fields = Object.getOwnPropertyNames(thrown as Error).map((key) => [key, Reflect.get(thrown as Error, key)]);
    expect(JSON.stringify(fields)).not.toContain("TESTMARK");
    expect(calls - before).toBe(error === "forbidden_key" ? 0 : 1);
    return;
  }
  const result = core.call(op, input);
  expect(calls - before).toBe(1);
  expect(JSON.stringify(result)).not.toContain("TESTMARK");
  expect(result).toEqual(envelope.result);
  expect(result).toMatchObject({ i18n_rules_version: "3" });
  return envelope.result.findings;
}

it("отклоняет имена свойств до входа в Wasm, включая объекты внутри пар", () => {
  for (const key of ["secret", "secrets", "token", "password", "passphrase", "api_key", "apikey", "authorization",
    "credential", "credentials", "private_key", "sdk", "exec", "argv", "shell", "script", "command", "API-Key"]) {
    check(payload({ [key]: "TESTMARK" }), "forbidden_key");
  }
  check(payload([], [["a.b", { password: "TESTMARK" }]]), "forbidden_key");
});

it("принимает Unicode и имена в данных обеих сторон", () => {
  for (const text of ["Bearer TESTMARK", "", "\t\n\0", "Привет 🍀"]) {
    const pairs = ["password", "token", "secret", "apiKey", "auth.form.token"].map((key) => [key, text]);
    expect(check(payload(pairs))).toEqual([]);
  }
});

it("проверяет формат пары и не принимает пары вместо политики", () => {
  for (const bad of [[["a", "TESTMARK"], ["a", "b"]], [["a", "TESTMARK", "b"]], [["a\0", "TESTMARK"]], [["a", { b: "TESTMARK" }]]]) {
    check(payload(bad), "i18n_catalog_format");
  }
  check({ ...payload([]), source_locale: [["a", "TESTMARK"]] }, "invalid_request");
});

it("не отражает текст в штатном ответе и при отказе", () => {
  const input = payload([["a.b", "ok"]], [["a.b", "TESTMARK"]]);
  expect(check(input)).toEqual([]);
  check({ ...input, extra: true }, "invalid_request");
});

it.each([
  ["ok", "TESTMARK {", "i18n_syntax", "locale=ru; key=a.b"],
  ["{TESTMARK}", "{other}", "i18n_placeholder_name", "locale=ru; key=a.b"],
  ["{other}", "{TESTMARK}", "i18n_placeholder_name", "locale=ru; key=a.b"],
  ["{TESTMARK}", "{TESTMARK, number}", "i18n_placeholder_type", "locale=ru; key=a.b"],
  ["{n, TESTMARK}", "{n, number}", "i18n_placeholder_type", "locale=ru; key=a.b"],
  ["{TESTMARK, plural, one {x} other {x}}", "{TESTMARK, plural, one {x} many {x} other {x}}", "i18n_plural_category", "locale=ru; key=a.b; missing=few"],
])("ограничивает evidence для %s → %s", (source, translation, rule, evidence) => {
  const findings = check(payload([["a.b", source]], [["a.b", translation]]));
  expect(findings).toEqual([expect.objectContaining({ rule, evidence })]);
});
