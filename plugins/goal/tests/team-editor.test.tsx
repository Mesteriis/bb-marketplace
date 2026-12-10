// @vitest-environment jsdom
import { useState } from "react";
import { fireEvent, render, waitFor, within } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";
import { BriefEditor } from "../src/ui/BriefEditor";
import type { Brief } from "../src/core/brief";
import { sample } from "./fixture";

installTestPluginRuntime();

it("configures distinct role models and preserves dependencies when a stage is removed", async () => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  Element.prototype.scrollIntoView = vi.fn();
  const catalog = vi.fn(async (provider = "codex") => ({
    providers: ["codex", "local"].map((id) => ({ id, label: id })),
    models: [{ id: provider + "-model", label: provider + "-model" }],
  }));
  function Editor() {
    const [brief, set] = useState<Brief>({
      ...sample,
      stages: [
        { name: "Parser", adrs: [] },
        { name: "API", adrs: [], dependsOn: [1] },
        { name: "UI", adrs: [], dependsOn: [2] },
        { name: "Docs", adrs: [] },
      ],
    });
    return (
      <>
        <BriefEditor
          brief={brief}
          change={set}
          models={catalog}
          adrs={async () => []}
        />
        <output>{JSON.stringify(brief)}</output>
      </>
    );
  }
  const view = render(<Editor />);
  const draft = (): Brief => JSON.parse(view.getByRole("status").textContent!);
  fireEvent.click(view.getByRole("checkbox", { name: "Команда по этапам" }));
  async function pick(name: string, value: string) {
    fireEvent.keyDown(view.getByRole("combobox", { name }), { key: "Enter" });
    fireEvent.click(await view.findByRole("option", { name: value }));
  }
  await waitFor(() => expect(catalog).toHaveBeenCalledWith(undefined));
  await pick("Провайдер исполнителя", "local");
  await pick("Модель исполнителя", "local-model");
  await pick("Провайдер ревьюера этапа", "codex");
  await pick("Модель ревьюера этапа", "codex-model");
  expect(draft().team).toEqual({
    worker: { providerId: "local", model: "local-model" },
    reviewer: { providerId: "codex", model: "codex-model" },
  });

  fireEvent.click(view.getByRole("button", { name: "Убрать этап 2" }));
  expect(draft().stages[1]).toMatchObject({ name: "UI", dependsOn: [1] });
  fireEvent.click(view.getByText("Без зависимостей"));
  fireEvent.click(
    within(
      view.getByRole("group", { name: "Предшественники этапа 3" }),
    ).getByRole("checkbox", { name: "2. UI" }),
  );
  expect(draft().stages[2].dependsOn).toEqual([2]);
  fireEvent.click(view.getByRole("checkbox", { name: "Команда по этапам" }));
  expect(draft().team).toBeUndefined();
  view.unmount();
});
