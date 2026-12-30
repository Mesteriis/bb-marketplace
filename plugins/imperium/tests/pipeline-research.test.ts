import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { proposalCommand, reportCommand } from "../src/core/orchestration/pipeline/research.ts";

it("команда местного поиска требует вывод и принимает ноль совпадений", () => {
  const cwd = mkdtempSync(join(tmpdir(), "imperium-research-test-"));
  try {
    mkdirSync(join(cwd, "docs/imperium/c1"), { recursive: true });
    const path = join(cwd, "docs/imperium/c1/local.md");
    const command = reportCommand("c1", "imperium-code");
    writeFileSync(path, "Охват: два доступных проекта\n");
    expect(spawnSync("/bin/sh", ["-c", command], { cwd }).status).toBe(1);
    writeFileSync(path, "Охват: два доступных проекта\r\nВывод:  \r\n");
    expect(spawnSync("/bin/sh", ["-c", command], { cwd }).status).toBe(1);
    writeFileSync(path, "Охват: два доступных проекта\nВывод: 0 совпадений\n");
    expect(spawnSync("/bin/sh", ["-c", command], { cwd }).status).toBe(0);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});


it.each([
  ["Кандидат: Импортёр\nИсточник: локальный\n", 1],
  ["Кандидат: Импортёр\nИсточник: \r\nОтклонено: нет\n", 1],
  ["Кандидат: Импортёр\nИсточник: локальный\nОтклонено: Другой — нет лицензии\n", 0],
  ["Кандидат: Импортёр\nИсточник: локальный\nОтклонено: нет\n", 0],
  ["Кандидат: Импортёр\nКандидат: Клон\nИсточник: локальный\nОтклонено: нет\n", 1],
  ["Кандидат: Импортёр\nИсточник: локальный\nОтклонено: нет\nОтклонено: Клон — цена\n", 1],
  ["Кандидат: Импортёр\r\nИсточник: локальный\r\nОтклонено: нет\r\n", 0],
] as const)("команда Штаба сверяет заполненные поля предложения", (body, status) => {
  const cwd = mkdtempSync(join(tmpdir(), "imperium-research-test-"));
  try {
    writeFileSync(join(cwd, "бриф проекта.md"), body);
    expect(spawnSync("/bin/sh", ["-c", proposalCommand("бриф проекта.md")], { cwd }).status).toBe(status);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});
