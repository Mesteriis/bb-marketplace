import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const script = fileURLToPath(new URL("./qd-12-probe.mjs", import.meta.url));
const actual = JSON.parse(execFileSync(process.execPath, ["--stack-size=4096", "--experimental-transform-types", script], {
  encoding: "utf8", maxBuffer: 8_000_000,
}));
const golden = JSON.parse(readFileSync(new URL("./qd-12.golden.json", import.meta.url), "utf8"));

it.each([
  ["deep", "глубокие деревья и длинные входы при одинаковом стеке 4 МиБ"],
  ["transactions", "откат транзакций и точек сохранения"],
  ["migrations", "проверка истории и применение миграций"],
  ["failures", "отказы записи, RELEASE и COMMIT"],
  ["sql", "фиксация и прерывание операций"],
  ["files", "сканирование и проверка идентичности файла"],
  ["names", "регистр имени файла"],
  ["guards", "обход дерева и сочетания нарушений"],
  ["samples", "источники и псевдонимы хэндла"],
  ["imports", "импорт драйвера, включая import ="],
  ["gates", "ворота создания базы, подготовки и транзакций"],
])("QD-12 — %s, %s: результат, отказ и журнал как в 4ad660a0", (key) => {
  expect(golden[key]).toBeInstanceOf(Array);
  expect(actual[key]).toEqual(golden[key]);
});

it("QD-12 — при смене файла чтение запрещено для scan и sha256", () => {
  expect(actual.files[5]).toEqual({
    mask: 5, trace: ["scan", "lstatSync"], outcome: { error: "Error", message: "file changed" },
  });
  expect(actual.files[21]).toEqual({
    mask: 21, trace: ["sha256", "lstatSync"], outcome: { error: "Error", message: "file changed" },
  });
});
