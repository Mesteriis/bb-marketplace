// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BriefDetails } from "../src/ui/BriefDetails";
import { sample } from "./fixture";

it("opens the plan on demand and reads each stage ADR from the displayed brief edition", async () => {
  const shared = { id: "shared", title: "Общее решение", revision: 3 };
  const local = { id: "local", title: "Решение этапа", revision: 1 };
  const brief = {
    ...sample,
    scope: "Только локальная доска",
    assumptions: "Открыто одно окно",
    questions: "Как восстановить пустой выбор?",
    checks: ["Сборка", "Проверка интерфейса"],
    adrs: [shared],
    stages: [{ name: "Проверка доски", adrs: [local, shared] }],
  };
  const card = vi.fn(async (_revision: number, _id: string) => ({
    revision: 1,
    content: "Текст решения этапа",
  }));
  const view = render(<BriefDetails brief={brief} revision={7} card={card} />);
  const toggle = view.getByRole("button", { name: "План" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByRole("button", { name: /Прочитать/ })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  for (const value of [
    "Только локальная доска",
    "Открыто одно окно",
    "Как восстановить пустой выбор?",
    "Сборка",
    "Проверка интерфейса",
  ]) {
    expect(view.getByText(value)).toBeTruthy();
  }
  const stage = within(view.getByRole("group", { name: "Проверка доски" }));
  expect(
    stage.getAllByRole("button", { name: "Прочитать Общее решение" }),
  ).toHaveLength(1);
  expect(card).not.toHaveBeenCalled();
  fireEvent.click(
    stage.getByRole("button", { name: "Прочитать Решение этапа" }),
  );
  expect(await stage.findByText("Текст решения этапа")).toBeTruthy();
  expect(card).toHaveBeenCalledWith(7, "local");

  view.rerender(<BriefDetails brief={brief} revision={5} card={card} />);
  expect(view.queryByText("Текст решения этапа")).toBeNull();
  fireEvent.click(
    stage.getByRole("button", { name: "Прочитать Решение этапа" }),
  );
  expect(await stage.findByText("Текст решения этапа")).toBeTruthy();
  expect(card).toHaveBeenLastCalledWith(5, "local");
  fireEvent.click(toggle);
  expect(view.queryByRole("button", { name: /Прочитать/ })).toBeNull();
  view.unmount();
});
