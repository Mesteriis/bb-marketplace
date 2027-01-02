import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createOutputKeeper, digestOf, renderDigest } from "../assets/imperium-check.mjs";

const passed = { exitCode: 0, timedOut: false, durationMs: 1200 };
const failed = { ...passed, exitCode: 2 };

it("не приписывает неизвестному выводу счётчики", () => {
  const digest = digestOf("make local", passed, "Проверяем\n5 failed в описании\nГотово\n");
  expect(digest).toEqual({ tool: null, unit: null, passed: null, failed: null, skipped: null, warnings: null,
    failures: [], more: [], hidden: 0, lines: 3 });
  expect(renderDigest("make local", passed, digest, "Готово")).toBe("✓ make local — код 0, 3 строки вывода (1,2 с)");
});

it("для неизвестной ошибки печатает хвост и путь полного вывода", () => {
  const digest = digestOf("make local", failed, "Начинаем\nОшибка сборки\n");
  expect(renderDigest("make local", failed, digest, "Ошибка сборки\n", "/work/failed.log")).toBe(
    "✗ make local — код 2, 2 строки вывода (1,2 с)\nОшибка сборки\nПолный вывод: /work/failed.log");
});

it("хранит начало и конец потока, считает отброшенные байты", () => {
  const keeper = createOutputKeeper(8);
  const encode = (text: string) => new TextEncoder().encode(text);
  keeper.push(encode("abcd"));
  keeper.push(encode("efghijk"));
  keeper.push(encode("lmnop"));
  expect(keeper.dropped()).toBe(8);
  expect(keeper.text()).toBe("abcd\n[Пропущено байт вывода: 8; строк всего: 1]\nmnop");
});

const sample = (name: string) => readFileSync(new URL(`./fixtures/check-output/${name}.txt`, import.meta.url), "utf8");

const cases = [
  ["vitest", "vitest run", "vitest", "tests", [1, 0, 1, null], [1, 1, 1, null], "example.test.mjs > outer > inner > mismatch", "expected 2 to be 3"],
  ["jest", "jest", "jest", "tests", [1, 0, 1, null], [1, 1, 1, null], "outer › inner › wrong", "Received: 1"],
  ["pytest", "pytest -q", "pytest", "tests", [1, 0, 1, null], [1, 1, 1, null], "test_sample.py::test_wrong", "assert 1 == 3"],
  ["go", "go test ./...", "go test", "packages", [2, 0, 0, null], [1, 1, 0, null], "example.test/digest/two", "panic: panic marker"],
  ["go-verbose", "go test -v ./...", "go test", "tests", [2, 0, 0, null], [1, 3, 0, null], "example.test/digest/two > TestPanic", "panic: panic marker"],
  ["cargo", "cargo test", "cargo test", "tests", [1, 0, 1, null], [1, 1, 0, null], "bad", "assertion `left == right` failed"],
  ["node", "node --test --test-reporter=tap", "node --test", "tests", [1, 0, 1, null], [1, 1, 1, null], "wrong", "1 !== 2"],
  ["node-spec", "node --test", "node --test", "tests", [1, 0, 1, null], [1, 1, 1, null], "wrong", "1 !== 2"],
  ["playwright", "playwright test", "playwright", "tests", [1, 0, 1, null], [1, 1, 1, null], "sample.spec.js:1:236 › outer › inner › wrong", "Received: 1"],
  ["tsc", "tsc --noEmit", "tsc", "problems", [null, 0, null, null], [null, 1, null, null], "TS2322", "Type 'string' is not assignable"],
  ["eslint", "eslint sample.js", "eslint", "problems", [null, 0, null, 1], [null, 1, null, 1], "/work/sample.js:2:1", "'unknown' is not defined"],
  ["ruff", "ruff check sample.py", "ruff", "problems", [null, 0, null, null], [null, 3, null, null], "F821", "Undefined name"],
  ["mypy", "mypy sample.py", "mypy", "problems", [null, 0, null, null], [null, 1, null, null], "sample.py:1", "Incompatible types"],
  ["golangci-lint", "golangci-lint run", "golangci-lint", "problems", [null, 0, null, null], [null, 1, null, null], "sample.go:2:6", "func unused is unused"],
  ["staticcheck", "staticcheck ./...", "staticcheck", "problems", [null, 0, null, null], [null, 1, null, null], "sample.go:2:6", "(U1000)"],
  ["pre-commit", "pre-commit run --all-files", "pre-commit", "checks", [2, 0, 1, null], [1, 1, 1, null], "sample check", "diagnostic from hook"],
] as const;

it.each(cases)("%s считает результаты и сохраняет исходные строки ошибок", (name, command, tool, unit, success, failure, label, fragment) => {
  const ok = digestOf(command, passed, sample(name + "-pass"));
  const text = sample(name + "-fail");
  const bad = digestOf(command, failed, text);
  expect([ok.tool, ok.unit, ok.passed, ok.failed, ok.skipped, ok.warnings]).toEqual([tool, unit, ...success]);
  expect([bad.tool, bad.unit, bad.passed, bad.failed, bad.skipped, bad.warnings]).toEqual([tool, unit, ...failure]);
  expect(bad.failures.find(item => item.name === label)?.text).toContain(fragment);
  for (const item of bad.failures) expect(text).toContain(item.text);
});

it.each([
  ["vitest-before-all", "vitest run", 0, 0, 1, "setup unavailable"],
  ["vitest-build", "vitest run", 0, 0, 0, "Parse failure"],
  ["vitest-timeout", "vitest run", 0, 1, 0, "Test timed out in 40ms"],
  ["cargo-build", "cargo test", 0, 0, 0, "cannot find function"],
  ["go-build", "go test ./...", 1, 1, 0, "undefined: notDefined"],
  ["pytest-setup", "pytest -q", 0, 1, 0, "fixture failed"],
  ["pytest-collection", "pytest -q", 0, 1, 0, "No module named 'unavailable_fixture_module'"],
] as const)("%s сохраняет ошибку до запуска теста, сборку или тайм-аут", (name, command, p, f, s, fragment) => {
  const output = sample(name);
  const digest = digestOf(command, failed, output);
  expect([digest.passed, digest.failed, digest.skipped]).toEqual([p, f, s]);
  expect(digest.failures.some(item => item.text.includes(fragment))).toBe(true);
  for (const item of digest.failures) expect(output).toContain(item.text);
});

it("Go JSON разделяет пакеты, сохраняет вложенный тест и панический стек", () => {
  const output = sample("go-json-fail");
  const digest = digestOf("go test -json ./...", failed, output);
  expect([digest.tool, digest.unit, digest.passed, digest.failed, digest.skipped]).toEqual(["go test", "tests", 1, 3, 0]);
  const panic = digest.failures.find(item => item.name === "example.test/digest/two > TestPanic");
  expect(panic?.text).toContain("panic: panic marker");
  expect(panic?.text).toContain("goroutine");
  const decoded = output.trimEnd().split("\n").map(line => JSON.parse(line) as { Package?: string; Output?: string })
    .filter(row => row.Package === "example.test/digest/two").map(row => row.Output ?? "").join("");
  expect(decoded).toContain(panic?.text);
  expect(digest.failures.find(item => item.name === "example.test/digest/two > TestOther/nested")?.text).toContain("incorrect result");
});

it("Go сохраняет дамп горутин при истечении времени даже без итога теста", () => {
  const digest = digestOf("go test -v -timeout=100ms ./...", failed, sample("go-timeout"));
  expect(digest.failures.map(item => item.text).join("\n")).toContain("test timed out after 100ms");
});

it("большой журнал теста Go оставляет место панике и стеку", () => {
  const output = sample("go-verbose-fail").replace("=== RUN   TestPanic\n",
    "=== RUN   TestPanic\n" + "строка отладки\n".repeat(900));
  const digest = digestOf("go test -v ./...", failed, output);
  const panic = digest.failures.find(item => item.name === "example.test/digest/two > TestPanic");
  expect(panic?.text).toHaveLength(4000);
  expect(panic?.text).toContain("panic: panic marker");
  expect(panic?.text).toContain("goroutine 20");
  expect(output).toContain(panic?.text);
});

it("Go JSON показывает диагностику сборки один раз, даже если пакет тоже сообщил отказ", () => {
  const digest = digestOf("go test -json ./...", failed, sample("go-json-build"));
  expect([digest.passed, digest.failed, digest.skipped]).toEqual([1, 0, 0]);
  expect(digest.failures).toEqual([{
    name: "example.test/digest/two [example.test/digest/two.test]",
    text: "# example.test/digest/two [example.test/digest/two.test]\ntwo/check_test.go:3:32: undefined: notDefined",
  }]);
});

it("UTF-8 переживает границу чанка и не печатает обломки символов на месте пропуска", () => {
  const bytes = new TextEncoder().encode("А😀Б😀В");
  const keeper = createOutputKeeper(10);
  keeper.push(bytes.subarray(0, 3));
  keeper.push(bytes.subarray(3));
  expect(keeper.dropped()).toBe(4);
  expect(keeper.text()).toBe("А\n[Пропущено байт вывода: 4; строк всего: 1]\nВ");
  const complete = createOutputKeeper(14);
  complete.push(bytes.subarray(0, 3));
  complete.push(bytes.subarray(3));
  expect(complete.text()).toBe("А😀Б😀В");
});

it("обёртка сохраняет ошибки разных программ, а счётчики берёт из последнего итога", () => {
  const output = sample("vitest-fail").replace("AssertionError: expected 2", "5 failed в сообщении\nAssertionError: expected 2") +
    sample("eslint-fail");
  const digest = digestOf("npm run check", failed, output);
  expect([digest.tool, digest.unit, digest.passed, digest.failed, digest.skipped, digest.warnings]).toEqual(["eslint", "problems", null, 1, null, 1]);
  expect(digest.failures.map(item => item.name)).toEqual(["example.test.mjs > outer > inner > mismatch", "/work/sample.js:2:1"]);
});

it("часть команды, до которой запуск не дошёл, не вытесняет настоящий итог", () => {
  const digest = digestOf("vitest run && tsc --noEmit && golangci-lint run", failed, sample("vitest-fail"));
  expect([digest.tool, digest.passed, digest.failed, digest.skipped]).toEqual(["vitest", 1, 1, 1]);
});

it("для сверки исходной версии подходят только полностью прочитанные имена упавших тестов", () => {
  const output = sample("vitest-fail");
  expect(digestOf("npm test", failed, output).testFailures).toEqual(["example.test.mjs > outer > inner > mismatch"]);
  expect(digestOf("npm test", failed, sample("vitest-build")).testFailures).toBeUndefined();
  expect(digestOf("npm test", failed, sample("vitest-before-all")).testFailures).toBeUndefined();
  expect(digestOf("npm test", failed, output + "\n[Пропущено байт вывода: 40000; строк всего: 210]\n").testFailures).toBeUndefined();
});

it.each([
  ["Node без полного пути", "node --test", sample("node-spec-fail")],
  ["префикс процесса", "npm test", sample("vitest-fail").split("\n").map(line => "api:test: " + line).join("\n")],
  ["два запуска Vitest", "npm test", sample("vitest-fail") + sample("vitest-fail")],
  ["ошибка до отчёта", "npm test", "src/client.ts:1: SyntaxError: invalid syntax\n" + sample("vitest-fail")],
  ["паника Go", "go test -json ./...", sample("go-json-fail")],
  ["срок отдельного теста", "vitest run", sample("vitest-timeout")],
])("не сравнивает неполный или неоднозначный результат: %s", (_, command, output) => {
  expect(digestOf(command, failed, output).testFailures).toBeUndefined();
});

function goRun(names: string[], packageOutput: string[] = []) {
  const pkg = "example.test/client";
  return [
    { Action: "start" },
    ...names.map(Test => ({ Action: "run", Test })),
    ...names.slice().reverse().map(Test => ({ Action: "fail", Test })),
    ...packageOutput.map(Output => ({ Action: "output", Output })),
    { Action: "fail" },
  ].map(event => JSON.stringify({ ...event, Package: pkg })).join("\n") + "\n";
}

it("сравнивает полный одиночный Go JSON по пакету и тесту", () => {
  expect(digestOf("go test -json ./...", failed, goRun(["TestRetry"])).testFailures).toEqual(["example.test/client > TestRetry"]);
});

it("не сравнивает Go по временному имени пакета без пути к файлу", () => {
  const output = goRun(["TestRetry"]).replaceAll("example.test/client", "command-line-arguments");
  expect(digestOf("go test -json ./client/a_test.go", failed, output).testFailures).toBeUndefined();
});

it.each(["TestMain: cleanup failed\n", "exit status 7\n"])("не сравнивает отдельный сбой пакета Go: %j", cause => {
  const output = goRun(["TestRetry"], ["FAIL\n", cause, "FAIL\texample.test/client\t0.002s\n"]);
  expect(digestOf("go test -json ./client", failed, output).testFailures).toBeUndefined();
});

it("принимает штатный итог пакета Go после упавшего теста", () => {
  const output = goRun(["TestRetry"], ["FAIL\n", "FAIL\texample.test/client\t0.002s\n"]);
  expect(digestOf("go test -json ./client", failed, output).testFailures).toEqual(["example.test/client > TestRetry"]);
});

it("не принимает два отчёта Go разных пакетов за один запуск", () => {
  const output = goRun(["TestRetry"]) + goRun(["TestRender"]).replaceAll("example.test/client", "example.test/view");
  expect(digestOf("go test -json ./client; go test -json ./view", failed, output).testFailures).toBeUndefined();
});

it("не приписывает родителю собственное падение по одному упавшему подтесту", () => {
  expect(digestOf("go test -json ./...", failed, goRun(["TestRetry", "TestRetry/timeout"])).testFailures).toBeUndefined();
  expect(digestOf("go test -json ./...", failed, goRun(["TestRetry"]).replace(/.*"Action":"fail","Package".*\n$/, "")).testFailures).toBeUndefined();
});

it("строка про 5 падений в диагностике не подменяет итог Vitest", () => {
  const output = sample("vitest-fail").replace("AssertionError:", "      Tests  5 failed (5)\nAssertionError:");
  const digest = digestOf("vitest run", failed, output);
  expect([digest.passed, digest.failed, digest.skipped]).toEqual([1, 1, 1]);
});

it("сохраняет ошибку неизвестного скрипта после известного итога и при чтении сводки из базы", () => {
  const command = "npm run check";
  const ended = { ...failed, exitCode: 1 };
  const output = sample("vitest-fail") + "\nmanifest: сломан\nnpm error code 1\nnpm error command failed\n";
  const digest = JSON.parse(JSON.stringify(digestOf(command, ended, output)));
  const rendered = renderDigest(command, ended, digest, "");
  expect(rendered).toContain("AssertionError: expected 2 to be 3");
  expect(rendered).toContain("\nЕщё в выводе:\nmanifest: сломан");
  expect(rendered).not.toContain("Start at");
  expect(rendered).not.toContain("Duration");
  expect(rendered).not.toContain("npm error");
});

it("показывает начало и конец остатка, пропуская служебный хвост", () => {
  const command = "npm run check";
  const output = sample("vitest-fail") + "\nnpm error code 1\n";
  expect(renderDigest(command, failed, digestOf(command, failed, output), "")).not.toContain("Ещё в выводе:");
  const long = output + "сбой открытия\n" + "ш".repeat(2500) + "\nmanifest: сломан\n";
  const remainder = renderDigest(command, failed, digestOf(command, failed, long), "").split("\nЕщё в выводе:\n")[1];
  expect(remainder).toMatch(/^сбой открытия\n/);
  expect(remainder).toContain("\n[Часть вывода пропущена]\n");
  expect(remainder?.split("\n[Часть вывода пропущена]\n").map(part => part.length)).toEqual([1000, 1000]);
  expect(remainder?.endsWith("\nmanifest: сломан")).toBe(true);
});

it.each([
  ["ruff check sample.py", "ruff-fail", "✗ ruff check sample.py — код 2, ошибок 3 (1,2 с)"],
  ["go test ./...", "go-fail", "✗ go test ./... — код 2, пакетов прошло 1, не прошло 1 (1,2 с)"],
  ["pre-commit run --all-files", "pre-commit-fail", "✗ pre-commit run --all-files — код 2, проверок прошло 1, не прошло 1, пропущено 1 (1,2 с)"],
] as const)("называет единицы сводки для %s", (command, name, title) => {
  const digest = digestOf(command, failed, sample(name));
  expect(renderDigest(command, failed, digest, "").split("\n")[0]).toBe(title);
});

it("сокращает название длинной команды в заголовке до 160 знаков с многоточием", () => {
  const command = `make ${"я".repeat(200)}`;
  const title = renderDigest(command, passed, digestOf(command, passed, ""), "");
  expect(title.match(/^✓ (.*?) — код 0, 0 строк вывода \(1,2 с\)$/)?.[1]).toHaveLength(160);
  expect(title).toContain("яя… — код 0");
});

it("pytest с кодом 5 говорит, что тестов не запущено", () => {
  const command = "pytest -q", output = "\nno tests ran in 0.01s\n", ended = { ...failed, exitCode: 5 };
  const digest = digestOf(command, ended, output);
  expect([digest.tool, digest.unit, digest.passed, digest.failed, digest.skipped]).toEqual(["pytest", "tests", 0, 0, 0]);
  expect(renderDigest(command, ended, digest, output)).toBe("✗ pytest -q — код 5, тестов не запущено (1,2 с)");
});

it("выводит код 0 и ошибку одновременно, а нулевой набор называет прямо", () => {
  const bad = digestOf("vitest run", passed, sample("vitest-fail"));
  expect(renderDigest("vitest run", passed, bad, "")).toMatch(/^⚠ код 0, но в выводе есть упавшие: 1 — vitest run — код 0, прошло 1, не прошло 1, пропущено 1/);
  const empty = digestOf("vitest run", failed, sample("vitest-build"));
  expect(renderDigest("vitest run", failed, empty, "")).toContain("тестов не запущено");
});

it("после 50 МиБ сохраняет начало и финальное падение, не копит весь поток", () => {
  const keeper = createOutputKeeper(16 * 1024 * 1024);
  const encode = (text: string) => new TextEncoder().encode(text);
  keeper.push(encode("начало потока\n"));
  const chunk = encode("a".repeat(1023) + "\n");
  for (let i = 0; i < 50 * 1024; i++) keeper.push(chunk);
  keeper.push(encode(sample("vitest-fail")));
  const output = keeper.text();
  expect(output.startsWith("начало потока\n")).toBe(true);
  expect(output.length).toBeLessThan(16_777_266);
  expect(digestOf("vitest run", failed, output).failures[0]?.name).toBe("example.test.mjs > outer > inner > mismatch");
});

it("ограничивает ошибки и имена и сообщает, где полный вывод", () => {
  const errors = Array.from({ length: 212 }, (_, i) =>
    ` FAIL  file.test.js > пример ${i} \x01\u202e<html>\n${"ошибка ".repeat(600)}\n⎯⎯[1/1]⎯⎯\n`);
  const output = ` RUN  v5.1.2 /work\n${errors.join("")}\n Test Files  1 failed (1)\n      Tests  212 failed (212)\n   Duration  200ms\n`;
  const digest = digestOf("vitest run", failed, output);
  expect(digest.failures).toHaveLength(10);
  expect(digest.failures[0]?.text).toHaveLength(4000);
  expect(digest.more).toHaveLength(200);
  expect(digest.hidden).toBe(2);
  expect(digest.failures[0]?.name).toBe("file.test.js > пример 0 <html>");
  const rendered = renderDigest("vitest run", failed, digest, "", "/work/complete.log");
  expect(rendered).not.toContain("<html>");
  expect(rendered).not.toContain("\u202e");
  expect(rendered.length).toBeLessThanOrEqual(16000);
  expect(rendered).toContain("Полный вывод: /work/complete.log");
  expect(rendered).toContain("Не показано имён:");
  const withRemainder = digestOf("npm run check", failed, output + "manifest: сломан\n");
  expect(withRemainder.failures).toHaveLength(10);
  const complete = renderDigest("npm run check", failed, withRemainder, "", "/work/complete.log");
  expect(complete.length).toBeLessThanOrEqual(16000);
  expect(complete).toContain("\nЕщё в выводе:\nmanifest: сломан\nПолный вывод: /work/complete.log");
});

it("складывает одинаковые единицы двух запусков и предупреждает об ошибках с кодом 0", () => {
  const cmd = "vitest run first; vitest run second";
  const digest = digestOf(cmd, passed, sample("vitest-fail") + sample("vitest-pass"));
  expect([digest.passed, digest.failed, digest.skipped]).toEqual([2, 1, 2]);
  expect(renderDigest(cmd, passed, digest, "")).toMatch(/^⚠ код 0, но в выводе есть упавшие: 1/);
});

it("сохраняет счётчики последней единицы и ошибки всех единиц при коде 0", () => {
  const command = "npm run check";
  const output = sample("vitest-fail") + sample("ruff-fail") + sample("eslint-fail");
  const digest = digestOf(command, passed, output);
  expect([digest.tool, digest.unit, digest.failed, digest.warnings]).toEqual(["eslint", "problems", 4, 1]);
  expect(renderDigest(command, passed, digest, "")).toMatch(/^⚠ код 0, но в выводе есть упавшие: 5/);
});

it("учитывает оба итога tsc, даже если диагностика первого запуска обрезана", () => {
  const command = "tsc --pretty";
  const output = "Found 3 errors in 2 files.\n" + sample("tsc-fail") + "\nFound 1 error in sample.ts:1\n";
  const digest = digestOf(command, passed, output);
  expect([digest.tool, digest.failed]).toEqual(["tsc", 4]);
  expect(renderDigest(command, passed, digest, "")).toMatch(/^⚠ код 0, но в выводе есть упавшие: 4/);
});

it.each(["ui:test:", "[ui]", "ui |"])("распознаёт префикс %s и сохраняет имя проверки", prefix => {
  const stdout = sample("vitest-fail").trimEnd().split("\n").map(line => `${prefix} ${line}`).join("\n");
  const side = sample("vitest-pass").trimEnd().split("\n").map(line => `api:test: ${line}`);
  const output = stdout.split("\n").flatMap((line, i) => side[i] ? [line, side[i]] : [line]).join("\n");
  const digest = digestOf("run checks", failed, output);
  expect([digest.passed, digest.failed, digest.skipped]).toEqual([2, 1, 2]);
  expect(digest.failures[0]?.name).toBe(`${prefix} example.test.mjs > outer > inner > mismatch`);
});

it("не принимает обычную причину и координату файла за имя потока", () => {
  const cmd = "npm run check";
  const output = sample("vitest-fail") + "\nerror: manifest сломан\nsrc/a.ts:3: неизвестное имя\n";
  const digest = digestOf(cmd, failed, output);
  expect(digest.failures.at(-1)).toEqual({ name: "Ещё в выводе:", text: "error: manifest сломан\nsrc/a.ts:3: неизвестное имя" });
});

it("показывает неполный разбор при коде 0 и считает все строки", () => {
  const keeper = createOutputKeeper(24);
  const bytes = new TextEncoder().encode("начало\n" + "средняя\r\n".repeat(100_000) + "конец");
  keeper.push(bytes.subarray(0, 28));
  keeper.push(bytes.subarray(28));
  const digest = JSON.parse(JSON.stringify(digestOf("make check", passed, keeper.text())));
  expect(digest.lines).toBe(100_002);
  expect(renderDigest("make check", passed, digest, "")).toContain("разбор неполный, пропущено 1,5 МБ");
});

it("строки, похожие на разделители, разбираются менее чем за 200 мс каждая", () => {
  const recognized = ["vitest-fail", "jest-fail", "pytest-fail", "node-fail", "playwright-fail", "cargo-fail",
    "go-fail", "tsc-fail", "eslint-fail", "ruff-fail", "mypy-fail", "staticcheck-fail"].map(sample).join("\n");
  for (const text of [
    "hook" + ".".repeat(16_000) + "Passed",
    ".".repeat(100_000), " ".repeat(100_000), "=".repeat(100_000), "_".repeat(100_000),
    "9".repeat(100_000), "()".repeat(50_000), "file.ts(1,2)" + " ".repeat(100_000) + "x",
    "____ " + " ".repeat(100_000) + "_x", "go test ".repeat(12_500),
  ]) {
    const start = performance.now();
    digestOf("npm run check", failed, text + "\n" + recognized);
    expect(performance.now() - start).toBeLessThan(200);
  }
}, 30_000);

it("сохраняет причину npm error и отфильтровывает служебные строки", () => {
  const command = "npm run check";
  const output = sample("vitest-fail") + '\nnpm error Missing script: "manifest"\nnpm error command not found\nnpm error code 1\nnpm error path /work\nnpm error command /bin/sh -c exit 1\nnpm error A complete log of this run can be found in: /work/npm.log\n';
  const rendered = renderDigest(command, failed, digestOf(command, failed, output), "");
  expect(rendered).toContain('\nЕщё в выводе:\nnpm error Missing script: "manifest"');
  expect(rendered).toContain("npm error command not found");
  expect(rendered).not.toContain("npm error command /bin/sh");
  expect(rendered).not.toContain("npm error code");
  expect(rendered).not.toContain("npm.log");
});
