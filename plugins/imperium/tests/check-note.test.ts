import { expect, it } from "vitest";
import { renderDigest } from "../assets/imperium-check.mjs";
import type { CheckDigest } from "../src/core/domain/check-digest.ts";
import { checkNote } from "../src/core/orchestration/pipeline/check-note.ts";

const run = { command: "npm test", exitCode: 1, timedOut: false, durationMs: 1200, tail: "" };
const repeatHint = "Остальное покажет повторный запуск проверки у себя";
const digest = {
  tool: "vitest", unit: "tests", passed: 0, skipped: 0, warnings: null, lines: 600,
} satisfies Partial<CheckDigest>;
const caseName = (index: number) => `Проверка ответа каталога, вариант ${String(index).padStart(3, "0")}`;
const error = (index: number) => ({ name: caseName(index), text: `Сбой ${String(index).padStart(3, "0")}: ${"д".repeat(290)}` });

it("в пределах 3960 знаков показывает несколько полных ошибок и не меньше 15 остальных имён", () => {
  const note = checkNote(renderDigest, run, {
    ...digest, failed: 300, hidden: 90,
    failures: Array.from({ length: 10 }, (_, index) => error(index + 1)),
    more: Array.from({ length: 200 }, (_, index) => caseName(index + 11)),
  }, 3960);
  expect(note.length).toBeLessThanOrEqual(3960);
  expect(note).toContain("Сбой 001: ");
  expect(note).toContain("Сбой 002: ");
  expect(note.match(/^  Проверка.*\n(?!Сбой)/gm)?.length ?? 0).toBeGreaterThanOrEqual(15);
  expect(note).toContain(repeatHint);
});

it("при длинной ошибке оставляет её целиком либо показывает имена всех шести тестов", () => {
  const large = "д".repeat(3800);
  const names = [
    "Каталог › обновление, когда новая карточка ещё не появилась в выдаче и предыдущий ответ уже удалён",
    "Каталог › получение списка при прерванном обновлении авторизации и завершении текущей сессии",
    "Каталог › проверка сортировки после очистки локального списка и повторной загрузки первой страницы",
    "Каталог › повтор запроса после отказа в доступе, смены роли и восстановления разрешений владельца",
    "Каталог › пустой ответ после переключения профиля, повторного входа и очистки пользовательского кэша",
  ];
  const note = checkNote(renderDigest, run, {
    ...digest, failed: 6, hidden: 0, failures: [{ name: "Каталог › длинная ошибка", text: large }], more: names,
  }, 3960);
  expect(note.length).toBeLessThanOrEqual(3960);
  expect(note).toContain("Каталог › длинная ошибка");
  if (note.includes(large)) {
    expect(note).toContain(repeatHint);
  } else {
    for (const name of names) expect(note).toContain(name);
    expect(note).not.toContain("Не показано");
  }
});

it("при 3942 знаках ошибки в пределах 3960 показывает её начало и конец", () => {
  const long = "Начало ошибки: " + "x".repeat(3913) + ". Конец ошибки";
  const note = checkNote(renderDigest, run, {
    ...digest, failed: 1, hidden: 0, failures: [{ name: "Каталог › сохранение", text: long }], more: [],
  }, 3960);
  expect(note.length).toBeLessThanOrEqual(3960);
  expect(note).toContain("Каталог › сохранение");
  expect(note).toMatch(/Начало ошибки: x+\n… пропущено 80 знаков …\nx+\. Конец ошибки/);
  expect(note).not.toContain("Не показано");
});
