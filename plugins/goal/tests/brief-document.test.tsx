// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";
import { BriefPanel } from "../src/ui/BriefPanel";
import type { Brief } from "../src/core/brief";
import type { View } from "../src/core/view";
import { sample } from "./fixture";

installTestPluginRuntime();

const edition = {
  revision: 1,
  brief: { ...sample, criteria: "Восстановить выбор", scope: "Одна доска" },
};
const initial: View = {
  current: edition,
  shown: edition,
  previous: null,
  decision: null,
  review: {
    root: "T",
    project: "P",
    revision: 1,
    id: "R",
    threadId: "C",
    status: "reported",
    detail: null,
    fallback: null,
    report: {
      verdict: "revise",
      reason: "Не задан пограничный случай",
      gaps: ["Что делать с пустым выбором?"],
      counterargument: "Есть значение по умолчанию",
      check: "Открыть доску повторно",
    },
  },
};

function mountPanel() {
  const save = vi.fn(async (base: number, brief: Brief) => ({
    revision: base + 1,
    brief,
  }));
  const props = {
    state: initial,
    title: "Фильтр задач",
    save,
    show: vi.fn(),
    models: vi.fn(),
    adrs: vi.fn(),
    request: vi.fn(),
    reconcile: vi.fn(),
    decision: vi.fn(),
    execute: vi.fn(async () => {}),
    resumeTeam: vi.fn(),
    resumeStage: vi.fn(),
    card: vi.fn(),
    openReviewer: vi.fn(),
    discuss: null,
  };
  const view = render(<BriefPanel {...props} />);
  return { view, props, save };
}

it("edits criteria from a review in the document and preserves concurrent edits to other fields", async () => {
  const { view, props, save } = mountPanel();
  expect(view.getByRole("heading", { name: "Фильтр задач" })).toBeTruthy();
  expect(view.getByText("Восстановить выбор")).toBeTruthy();
  const issue = view
    .getAllByText("Что делать с пустым выбором?")[0]
    .closest("details")!;
  if (!issue.open) fireEvent.click(issue.querySelector("summary")!);
  fireEvent.click(view.getByRole("button", { name: "Уточнить критерии" }));
  const field = view.getByRole("textbox", { name: "Критерии готовности" });
  expect(document.activeElement).toBe(field);
  expect(view.queryAllByRole("textbox")).toHaveLength(1);
  fireEvent.change(field, {
    target: { value: "Пустой выбор восстанавливается" },
  });
  const next = { revision: 2, brief: { ...edition.brief, scope: "Две доски" } };
  view.rerender(
    <BriefPanel
      {...props}
      state={{
        ...initial,
        shown: next,
        current: next,
        previous: edition,
        review: null,
      }}
    />,
  );
  expect(
    (view.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(view.getByRole("button", { name: /поверх v2/ }));
  fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]).toMatchObject([
    2,
    { criteria: "Пустой выбор восстанавливается", scope: "Две доски" },
  ]);
  view.unmount();
});

it("keeps historical editions read-only and lets the owner cancel an inline edit without saving", () => {
  const { view, props, save } = mountPanel();
  fireEvent.click(
    view.getByRole("button", { name: "Изменить ожидаемый результат" }),
  );
  fireEvent.change(view.getByLabelText("Ожидаемый результат"), {
    target: { value: "Черновик" },
  });
  fireEvent.click(view.getByRole("button", { name: "Отмена" }));
  expect(save).not.toHaveBeenCalled();
  expect(view.getByText("Первый результат")).toBeTruthy();
  view.rerender(
    <BriefPanel
      {...props}
      state={{ ...initial, current: { revision: 2, brief: sample } }}
    />,
  );
  expect(
    view.queryByRole("button", { name: /Изменить|Уточнить|Согласовать/ }),
  ).toBeNull();
  expect(view.getByText("Не задан пограничный случай")).toBeTruthy();
  view.unmount();
});

it("lets the owner pick goal ADRs without writing until save", async () => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const { view, props, save } = mountPanel();
  const pin = { id: "adr-3", title: "Хранение настроек", revision: 3 };
  props.adrs.mockResolvedValue([pin]);
  fireEvent.click(view.getByRole("button", { name: /Связанные ADR/ }));
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Хранение настроек" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Готово" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]).toMatchObject([
    1,
    { adrs: [{ id: "adr-3", revision: 3 }] },
  ]);
  view.unmount();
});

it("jumps from the document header to the reviewed edition without changing it", () => {
  const { view, props, save } = mountPanel();
  const link = view.getByRole("button", { name: "Перейти к ревью v1" });
  fireEvent.click(link);
  expect(
    document.activeElement?.contains(
      view.getByRole("region", { name: "Ревью брифа" }),
    ),
  ).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(props.show).not.toHaveBeenCalled();
  view.unmount();
});


it("dispatches the displayed brief from the panel", async () => {
  const { view, props } = mountPanel();
  fireEvent.click(view.getByRole("button", { name: "Выполнить бриф v1" }));
  await waitFor(() => expect(props.execute).toHaveBeenCalledWith(1));
  view.unmount();
});

it("shows team evidence, opens the pair's threads and resumes only an active execution", async () => {
  const { view, props } = mountPanel();
  const run: NonNullable<View["teamRun"]> = {
    final: "waiting", evidence: "", issue: "Доставка не подтверждена", active: true,
    stages: [{
      stage: 1, name: "Фильтр", attempt: 2, state: "escalated", evidence: "Нужен формат даты",
      workerThreadId: "worker", reviewerThreadId: "reviewer",
    }],
  };
  const state = { ...initial, current: { ...edition, revision: 2 }, teamRun: run };
  view.rerender(<BriefPanel {...props} state={state} />);
  expect(view.getByText("Нужен формат даты")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Тред исполнителя" }));
  fireEvent.click(view.getByRole("button", { name: "Тред ревьюера" }));
  expect(props.openReviewer.mock.calls).toEqual([["worker"], ["reviewer"]]);
  fireEvent.change(view.getByRole("textbox", { name: "Решение по этапу 1" }), { target: { value: " ISO " } });
  fireEvent.click(view.getByRole("button", { name: "Вернуть этап в работу" }));
  await waitFor(() => expect(props.resumeStage).toHaveBeenCalledWith(1, 1, 2, "ISO"));
  fireEvent.click(view.getByRole("button", { name: "Сверить и продолжить" }));
  await waitFor(() => expect(props.resumeTeam).toHaveBeenCalledWith(1));
  view.rerender(<BriefPanel {...props} state={{ ...state, teamRun: { ...run, active: false } }} />);
  expect(view.queryByRole("button", { name: "Вернуть этап в работу" })).toBeNull();
  expect(view.queryByRole("button", { name: "Сверить и продолжить" })).toBeNull();

  view.rerender(<BriefPanel {...props} state={{ ...initial, shown: state.current, current: state.current,
    review: null, activeTeamRevision: 1 }} />);
  fireEvent.click(view.getByRole("button", { name: "Открыть выполняемую v1" }));
  expect(props.show).toHaveBeenCalledWith(1);

  view.rerender(<BriefPanel {...props} state={{ ...initial, teamRun: run }} />);
  expect(view.queryByRole("button", { name: /Выполнить бриф|Запустить команду/ })).toBeNull();
  view.unmount();
});
