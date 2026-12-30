import { describe, expect, it } from "vitest";
import { refusedStep } from "./pipeline.ts";
import { repoRefusalText } from "./repo-refusal.ts";

it.each([
  ["previous_thread_refused", "BB отказал в остановке прежнего треда."],
  ["previous_thread_stopping", "Прежний тред ещё останавливается."],
  ["previous_thread_background", "В прежнем треде продолжается фоновая работа."],
  ["previous_thread_unread", "BB не отдал состояние прежнего треда."],
])("объясняет причину задержки повторного пуска %s", (reason, text) => {
  expect(refusedStep("attempt_still_open", { reason })).toBe(text);
});

describe("отказ Git в окне Империума", () => {
  it("называет настройку, рабочую копию и действие владельца", () => {
    expect(refusedStep("repo_config_not_allowed", {
      setting: "core.sparseCheckout", configFile: "config.worktree рабочей копии",
    })).toBe("В config.worktree рабочей копии включён sparse-checkout (core.sparseCheckout). Империуму нужна полная копия. Создайте отдельный полный клон и привяжите его в BB.");
  });

  it("не выводит имя файла и настройки из неподдерживаемых данных", () => {
    expect(repoRefusalText("repo_config_not_allowed", { setting: "неизвестный ключ", configFile: "/другой/файл" }))
      .toBe("Проверьте настройки Git в .git/config и повторите действие.");
  });

  it("называет неизвестный ключ и файл, из которого его нужно убрать", () => {
    expect(repoRefusalText("repo_config_not_allowed", { setting: "hook.*.command", configFile: ".git/config.worktree" }))
      .toBe("Империуму мешает настройка hook.*.command в .git/config.worktree. Уберите её из этого файла и повторите действие.");
  });
});
