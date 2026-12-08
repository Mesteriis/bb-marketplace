// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";
import { sample } from "./fixture";
it("a late response for A cannot overwrite B and opening the tab performs no writes", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const slot = app.tabs.find((t) => t.id === "brief");
  expect(slot).toMatchObject({
    context: { kind: "thread" },
    availability: "action",
  });
  const Tab = slot!.component as React.ComponentType<{ threadId: string }>;
  const fill = (outcome: string) => {
    const e = { revision: 1, brief: { ...sample, outcome } };
    return {
      shown: e,
      current: e,
      previous: null,
      decision: null,
      review: null,
    };
  };
  let resolve!: (x: ReturnType<typeof fill>) => void;
  const first = new Promise<ReturnType<typeof fill>>((r) => {
    resolve = r;
  });
  const view = renderSlot(
    { component: Tab },
    { threadId: "A" },
    {
      rpc: {
        read: (raw) =>
          (raw as { threadId: string }).threadId === "A"
            ? first
            : fill("Бриф второго треда"),
      },
    },
  );
  view.rerender(<Tab threadId="B" />);
  await view.findByText("Бриф второго треда");
  await act(async () => resolve(fill("Бриф первого треда")));
  expect(view.queryByText("Бриф первого треда")).toBeNull();
  expect(view.rpcCalls.every((c) => c.method === "read")).toBe(true);
  view.unmount();
});
it("can read a pinned ADR without saving a new version", async () => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const app = await loadPluginApp(() => import("../app"));
  const Tab = app.tabs.find((t) => t.id === "brief")!
    .component as React.ComponentType<{ threadId: string }>;
  const pin = { id: "spec_pin", title: "ADR-020", revision: 2 };
  const e = { revision: 1, brief: { ...sample, adrs: [pin] } };
  const view = renderSlot(
    { component: Tab },
    { threadId: "A" },
    {
      rpc: {
        read: () => ({
          shown: e,
          current: e,
          previous: null,
          decision: null,
          review: null,
        }),
        card: () => ({ content: "Текст решения.", revision: 2 }),
      },
    },
  );
  fireEvent.click(await view.findByRole("button", { name: "План" }));
  fireEvent.click(view.getByRole("button", { name: /Прочитать ADR-020/ }));
  await waitFor(() => expect(view.getByText("Текст решения.")).toBeTruthy());
  expect(view.rpcCalls.map((c) => c.method)).not.toContain("save");
  view.unmount();
});

it("keeps edits made while saving and bases the next save on the returned edition", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const Tab = app.tabs.find((t) => t.id === "brief")!
    .component as React.ComponentType<{ threadId: string }>;
  let current = { revision: 1, brief: sample };
  let finish!: () => void;
  const save = vi.fn(async (input: unknown) => {
    const { brief, expectedRevision } = input as typeof current & {
      expectedRevision: number;
    };
    if (expectedRevision === 1)
      await new Promise<void>((r) => {
        finish = r;
      });
    return (current = { brief, revision: expectedRevision + 1 });
  });
  const view = renderSlot(
    { component: Tab },
    { threadId: "A" },
    {
      rpc: {
        read: () => ({
          current,
          shown: current,
          review: null,
          decision: null,
          previous: null,
        }),
        models: () => ({ providers: [], models: [] }),
        save,
      },
    },
  );
  fireEvent.click(await view.findByRole("button", { name: "Изменить бриф" }));
  const field = view.getByRole("textbox", { name: "Ожидаемый результат" });
  fireEvent.change(field, { target: { value: "Первая правка" } });
  fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  fireEvent.change(field, { target: { value: "Продолжил писать" } });
  await act(async () => finish());
  expect(
    (
      view.getByRole("textbox", {
        name: "Ожидаемый результат",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("Продолжил писать");
  fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
  await waitFor(() =>
    expect(save.mock.calls[1]?.[0]).toMatchObject({
      expectedRevision: 2,
      brief: { outcome: "Продолжил писать" },
    }),
  );
  view.unmount();
});

it("rereads the edition once the socket reconnects", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const Tab = app.tabs.find((t) => t.id === "brief")!
    .component as React.ComponentType<{ threadId: string }>;
  const brief = { ...sample };
  const data = () => ({
    current: { revision: 1, brief },
    shown: { revision: 1, brief },
    previous: null,
    decision: null,
    review: null,
  });
  const view = renderSlot(
    { component: Tab },
    { threadId: "A" },
    { rpc: { read: data } },
  );
  await view.findByText("Первый результат");
  await view.setRealtimeConnectionState("reconnecting");
  brief.outcome = "Получен отчёт после восстановления";
  await view.setRealtimeConnectionState("connected");
  await view.findByText(brief.outcome);
  expect(view.rpcCalls.filter((c) => c.method === "read")).toHaveLength(2);
  view.unmount();
});

it("shows the edition under review including scope, criteria, pinned versions and changed fields", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const slot = app.pendingInteractions.find((f) => f.id === "brief-response")!;
  const view = renderSlot(slot, {
    interaction: {
      id: "I",
      threadId: "C",
      createdAt: 0,
      expiresAt: null,
      title: "Бриф v2",
      payload: {
        revision: 2,
        brief: {
          ...sample,
          scope: "В одном треде",
          criteria: "Видна очередь",
          adrs: [{ id: "a", title: "ADR-042", revision: 3 }],
        },
        report: {
          verdict: "ready",
          reason: "Достаточно",
          gaps: [],
          counterargument: "Есть риск",
          check: "Прогон",
        },
        fallback: null,
        changes: ["Границы"],
      },
    },
    submit: async () => {},
    cancel: async () => {},
  });
  expect(view.getByText("В одном треде")).toBeTruthy();
  expect(view.getByText("Видна очередь")).toBeTruthy();
  expect(view.getByText(/ADR-042 · v3/)).toBeTruthy();
  expect(view.getByText(/Изменились поля/)).toBeTruthy();
  expect(view.getByText("Прогон")).toBeTruthy();
  view.unmount();
});

it("focuses the main chat composer with its draft intact and leaves another thread's composer alone", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const Tab = app.tabs.find((t) => t.id === "brief")!
    .component as React.ComponentType<{ threadId: string }>;
  const e = { revision: 1, brief: sample };
  for (const owner of ["A", "B"]) {
    const view = renderSlot(
      { component: Tab },
      { threadId: "A" },
      {
        rpc: {
          read: () => ({
            current: e,
            shown: e,
            previous: null,
            review: null,
            decision: null,
          }),
        },
        composer: {
          text: "Уже пишу",
          scope: {
            kind: "thread",
            threadId: owner,
            projectId: "P",
            environmentId: null,
          },
        },
      },
    );
    try {
      fireEvent.click(
        await view.findByRole("button", { name: "Обсудить в чате" }),
      );
      expect(view.composer.focusCount).toBe(owner === "A" ? 1 : 0);
      expect(view.composer.text).toBe("Уже пишу");
      expect(view.composer.submits).toHaveLength(0);
    } finally {
      view.unmount();
    }
  }
});
