// @vitest-environment jsdom
import React from "react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
installTestPluginRuntime();
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { AdrPicker } from "../src/ui/AdrPicker";
import { blankBrief } from "../src/core/brief";
it("opens the ADR menu above the form and keeps inherited pins while searching", async () => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const pin = { id: "spec_one", title: "ADR-002 Architecture", revision: 1 };
  const extra = { id: "spec_two", title: "ADR-020 API", revision: 3 };
  function Panel() {
    const [brief, set] = React.useState({
      ...blankBrief(),
      adrs: [pin],
      stages: [{ name: "Ревью", adrs: [] as (typeof pin)[] }],
    });
    return (
      <AdrPicker
        brief={brief}
        change={set}
        catalog={async () => [pin, extra]}
        scope={0}
      />
    );
  }
  const view = render(<Panel />);
  fireEvent.click(screen.getByRole("button", { name: "Выбрать ADR" }));
  const menu = await screen.findByRole("dialog");
  expect(view.container.contains(menu)).toBe(false);
  const inherited = await within(menu).findByRole("checkbox", {
    name: /ADR-002/,
  });
  expect(inherited.getAttribute("data-disabled")).not.toBeNull();
  fireEvent.change(within(menu).getByRole("searchbox"), {
    target: { value: "API" },
  });
  const option = within(menu).getByRole("checkbox", { name: /ADR-020/ });
  fireEvent.click(option);
  expect(option.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(menu).getByRole("button", { name: "Готово" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view.getByText(/ADR-020 API/)).toBeTruthy();
  view.unmount();
});

it("shows both stage and inherited revisions and lets the user remove the stage pin", async () => {
  const inherited = { id: "spec_one", title: "ADR-020", revision: 2 };
  const local = { ...inherited, revision: 1 };
  function Panel() {
    const [brief, set] = React.useState({
      ...blankBrief(),
      adrs: [inherited],
      stages: [{ name: "Этап", adrs: [local] }],
    });
    return (
      <AdrPicker
        brief={brief}
        change={set}
        catalog={async () => [inherited]}
        scope={0}
      />
    );
  }
  const view = render(<Panel />);
  expect(within(view.getByRole("list")).getByText(/v1/)).toBeTruthy();
  expect(within(view.getByRole("list")).getByText(/v2.*из цели/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Выбрать ADR" }));
  const menu = await view.findByRole("dialog");
  const [own, shared] = await within(menu).findAllByRole("checkbox");
  expect(own?.getAttribute("data-disabled")).toBeNull();
  expect(shared?.getAttribute("data-disabled")).not.toBeNull();
  fireEvent.click(own!);
  expect(within(view.getByRole("list")).queryByText(/v1/)).toBeNull();
  view.unmount();
});
