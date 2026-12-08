// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Report } from "../src/core/brief-review";
import { BriefReview } from "../src/ui/BriefReview";

afterEach(cleanup);

const report: Report = {
  verdict: "revise",
  reason: "Не определено поведение после открытия.",
  gaps: [
    "Пустой выбор разрешён.",
    "Испорченный файл.\nСравните начальное состояние и видимые карточки.",
  ],
  counterargument: "Начальное состояние могло быть указано в границах.",
  check: "Открыть доску с пустым фильтром.",
};
const version = { revision: 3, providerId: "codex", model: "review-model" };

it("opens a finding for this edition and hands off to criteria editing on demand", () => {
  function Example() {
    const [editing, setEditing] = useState(false);
    return editing ? (
      <textarea aria-label="Критерии" />
    ) : (
      <BriefReview
        {...version}
        report={report}
        onEditCriteria={() => setEditing(true)}
      />
    );
  }
  const view = render(<Example />);
  const region = view.getByRole("region", { name: /ревью/i });
  expect(within(region).getByText(/v3\b/)).toBeTruthy();
  expect(
    within(region).getByRole("heading", { name: "Нужны правки" }),
  ).toBeTruthy();
  const issue = Array.from(region.querySelectorAll("details")).find((item) =>
    item.querySelector("summary")?.textContent?.includes("Испорченный файл."),
  );
  expect(issue?.open).toBe(false);
  fireEvent.click(issue!.querySelector("summary")!);
  expect(issue!.open).toBe(true);
  expect(
    within(issue!).getByText(
      "Испорченный файл. Сравните начальное состояние и видимые карточки.",
      { selector: "p" },
    ).textContent,
  ).toBe("Испорченный файл.\nСравните начальное состояние и видимые карточки.");
  fireEvent.click(
    within(issue!).getByRole("button", { name: "Уточнить критерии" }),
  );
  expect(view.getByRole("textbox", { name: "Критерии" })).toBeTruthy();
});

it("keeps historical feedback readable without offering to edit the edition", () => {
  const view = render(<BriefReview {...version} report={report} />);
  expect(
    view.getByText("Не определено поведение после открытия."),
  ).toBeTruthy();
  expect(
    view.getByText("Начальное состояние могло быть указано в границах."),
  ).toBeTruthy();
  expect(view.getByText("Открыть доску с пустым фильтром.")).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Уточнить критерии", hidden: true }),
  ).toBeNull();
});

it("shows a ready verdict without fabricating a finding for an empty list", () => {
  const view = render(
    <BriefReview
      {...version}
      report={{ ...report, verdict: "ready", gaps: [] }}
    />,
  );
  expect(
    view.getByRole("heading", { name: "Готов к согласованию" }),
  ).toBeTruthy();
  expect(view.queryByText(/Замечани/)).toBeNull();
});
