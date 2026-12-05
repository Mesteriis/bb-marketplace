import { test } from "node:test";
import assert from "node:assert/strict";
import { riskLabels } from "../src/core/diff-risk-labels.ts";
import { fileRisks } from "../src/core/diff-risks.ts";
import { format } from "../src/core/i18n/language.ts";

const patchOf = (lines: string[]) => "@@ -1," + lines.length + " +1," + lines.length + " @@\n" + lines.join("\n") + "\n";
const risky = fileRisks("a.test.ts", patchOf(["+x\u202E", "+y\u202E", "-expect(a)", "-expect(b)", "-expect(c)", "+it.skip('x')"]));

test("the labels in English: the counts, the places, what was counted", () => {
  const labels = riskLabels(risky, (key, values) => format("en", key, values));
  assert.deepEqual(labels.map(label => label.text), ["hidden direction characters (2)", "tests weakened: −3 assertions · 1 skip"]);
  assert.match(labels[0]!.title, /line 1, column 2 in UTF-16 units \(U\+202E\); line 2, column 2 in UTF-16 units \(U\+202E\)/);
  assert.match(labels[1]!.title, /\.skip, \.only/);
});

test("the labels in Russian take the plural forms", () => {
  const labels = riskLabels(risky, (key, values) => format("ru", key, values));
  assert.deepEqual(labels.map(label => label.text), ["скрытые символы направления (2)", "ослаблены тесты: −3 проверки · 1 пропуск"]);
  const five = fileRisks("a.test.ts", patchOf(Array.from({length: 5}, () => "-expect(a)").concat(["+it.skip('x')", "+it.skip('y')"])));
  assert.equal(riskLabels(five, (key, values) => format("ru", key, values))[0]!.text, "ослаблены тесты: −5 проверок · 2 пропуска");
});

test("a clean file, or one without its patch, has no labels; no title holds a line of the file", () => {
  assert.deepEqual(riskLabels(null, (key) => key), []);
  assert.deepEqual(riskLabels(fileRisks("a.ts", patchOf(["+fine"])), (key) => key), []);
  const secret = fileRisks("a.ts", patchOf(["+token\u202E-line-text"]));
  assert.ok(!riskLabels(secret, (key, values) => format("en", key, values)).some(label => label.title.includes("line-text")));
});
