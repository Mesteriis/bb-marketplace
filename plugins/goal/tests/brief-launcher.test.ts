import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";

it("opens the registered brief tab from the current thread's plus menu without submitting the draft", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const menu = app.composerCustomizations.find((c) =>
    c.plusMenu?.some((item) => item.label === "Makosh Goal"),
  );
  expect(menu?.scopes).toEqual(["thread"]);
  const item = menu!.plusMenu!.find((item) => item.label === "Makosh Goal")!;
  const openTab = vi.fn(() => true);
  await item.run({ panel: { openTab } } as unknown as Parameters<
    typeof item.run
  >[0]);
  expect(openTab.mock.calls).toEqual([
    [
      {
        tab: {
          id: "brief",
          context: { kind: "thread" },
          availability: "action",
        },
        title: "Makosh Goal",
      },
    ],
  ]);
  expect(app.tabs.find((tab) => tab.id === "brief")).toMatchObject({
    context: { kind: "thread" },
    availability: "action",
  });
});
