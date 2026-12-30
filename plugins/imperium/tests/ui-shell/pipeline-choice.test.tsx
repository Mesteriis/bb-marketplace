// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Manage } from "../../src/ui/pipeline/manage-menu.tsx";
import type { Snapshot } from "../../src/ui/pipeline/port.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

it("показывает текст разработки и отправляет выбранный владельцем источник с показанной ревизией", async () => {
  const snapshot = {
    run: { runId: "study", rev: 7, state: "waiting_owner", stageKey: "last", resultHead: "a".repeat(40),
      title: "Офлайн-каталог",
      projectChoice: { brief: "Кандидат: B\nИсточник: /предложение\nСлабое место: Перенос данных\nОтклонено: A — нет офлайн-режима\n\nТолько офлайн.",
        objections: ["1. Цена миграции"], compare: "Сравнение A и B", trial: "Проверка B" } },
    stages: [],
  } as unknown as Snapshot;
  const send = vi.fn(async () => true);
  mount(<Manage data={snapshot} busy={false} send={send} allowed={["choose"]} />);
  const button = (label: string) => Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.trim() === label);
  await click(button("Выбрать способ"));
  const dialog = document.querySelector("dialog")!;
  const screening = dialog.textContent!;
  const sections = ["Рекомендация Штаба", "Перенос данных", "Возражения оппонента", "Цена миграции", "Отклонённые варианты",
    "A — нет офлайн-режима", "Сравнение", "Проба", "Способ"];
  for (const part of sections) expect(screening).toContain(part);
  expect(sections.slice(1).every((part, i) => screening.indexOf(sections[i]!) < screening.indexOf(part))).toBe(true);
  // Способ заранее не выбран: иначе «Подтвердить» закрывает обсуждение решением, которого владелец не принимал.
  const select = document.querySelector<HTMLSelectElement>("dialog select")!;
  expect(select.value).toBe("");
  expect(screening).toContain("Выберите способ");
  expect(screening).not.toContain("Проект не создаётся.");
  expect(button("Подтвердить выбор")!.disabled).toBe(true);
  await act(async () => {
    select.value = "use";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(dialog.textContent).toContain("Будет инструкция по подключению. Проект не создаётся.");
  expect(button("Подтвердить выбор")!.disabled).toBe(false);
  await act(async () => {
    select.value = "fork";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const source = document.querySelector<HTMLInputElement>("dialog input[type=text]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(source, "/мой/репозиторий");
    source.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const preview = Array.from(dialog.querySelectorAll("details")).find((item) => item.querySelector("summary")?.textContent === "Текст заявки «Разработка»");
  expect(preview?.open).toBe(false);
  expect(preview?.textContent).toContain("Только офлайн");
  expect(preview?.textContent).toContain("Источник: /мой/репозиторий");
  expect(preview?.textContent).toContain("Обсуждение: Офлайн-каталог.");
  expect(preview?.textContent).not.toContain("#run-study");
  await click(button("Подтвердить выбор"));
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: "pipeline.run.choose", expectedRev: 7, scope: { campaign: "study" },
    payload: { choice: "fork", shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", source: "/мой/репозиторий" },
  });
});
