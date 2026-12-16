// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HealthGetOutput } from "../../src/core/contract.ts";
import type { rpcContract } from "../../src/adapters/bb/rpc-contract.ts";
import { attachments, healthy, incident, transfer } from "../ui/fixtures.ts";

afterEach(cleanup);

const view = (overrides: Partial<HealthGetOutput> = {}): HealthGetOutput => ({
  diagnosis: incident,
  attachments,
  transfer: null,
  bannerHidden: false,
  newThreadTitle: null,
  ...overrides,
});

const load = () => loadPluginApp(() => import("../../src/adapters/bb/app.tsx"));

async function banner() {
  const app = await load();
  expect(app.composerCustomizations).toHaveLength(1);
  return app.composerCustomizations[0]!;
}

const threadScope = { kind: "thread", threadId: "thr_a" } as const;

describe("what the plugin registers", () => {
  it("one thread-scoped banner in a card and one thread Info section", async () => {
    const app = await load();
    expect(app.composerCustomizations).toHaveLength(1);
    const composer = app.composerCustomizations[0]!;
    expect(composer.scopes).toEqual(["thread"]);
    expect(composer.banners).toHaveLength(1);
    expect(composer.banners?.[0]?.chrome).toBe("card");
    expect(app.threadInfoSections).toHaveLength(1);
  });
});

describe("the composer banner", () => {
  function render(handlers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return banner().then((composer) =>
      renderSlot<object, typeof rpcContract>(
        composer.banners![0]!,
        {},
        { rpc: handlers as never, composer: { scope: threadScope }, ...extra },
      ),
    );
  }

  it("reads the health of the composer's thread and starts a transfer", async () => {
    const start = vi.fn(() => transfer({ step: "spawning" }));
    const slot = await render({ "health.get": () => view(), "transfer.start": start });
    fireEvent.click(await slot.findByRole("button", { name: "Перенести в новый тред" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]).toEqual([{ threadId: "thr_a" }]);
    expect(slot.inspection.rpcCalls[0]).toEqual({ method: "health.get", input: { threadId: "thr_a" } });
    slot.lifecycle.unmount();
  });

  it("dismisses the banner for the thread", async () => {
    const dismiss = vi.fn(() => ({ ok: true }));
    const slot = await render({ "health.get": () => view(), "health.dismiss": dismiss });
    fireEvent.click(await slot.findByRole("button", { name: "Скрыть" }));
    await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
    expect(dismiss.mock.calls[0]).toEqual([{ threadId: "thr_a" }]);
    slot.lifecycle.unmount();
  });

  it("archives the old thread after a move", async () => {
    const archive = vi.fn(() => transfer({ step: "archived" }));
    const slot = await render({
      "health.get": () => view({ transfer: transfer({ step: "moved", blockedBy: ["Автоархивация выключена"] }) }),
      "transfer.archive": archive,
    });
    fireEvent.click(await slot.findByRole("button", { name: "В архив" }));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
    slot.lifecycle.unmount();
  });

  it("opens the new thread of a finished transfer in the host", async () => {
    const slot = await render({
      "health.get": () =>
        view({ transfer: transfer({ step: "archived", newThreadId: "thr_b" }), newThreadTitle: "Свежий" }),
    });
    fireEvent.click(await slot.findByRole("button", { name: "Свежий" }));
    expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_b" }]);
    slot.lifecycle.unmount();
  });

  it("shows a refused write as text", async () => {
    const slot = await render({
      "health.get": () => view(),
      "transfer.start": () => {
        throw new Error("Тред занят");
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Перенести в новый тред" }));
    expect(await slot.findByText("Тред занят")).toBeTruthy();
    slot.lifecycle.unmount();
  });

  it("keeps the buttons disabled from the press until the refetch after the write settles", async () => {
    let releaseRefetch: (value: HealthGetOutput) => void = () => {};
    let reads = 0;
    const start = vi.fn(() => transfer({ step: "spawning" }));
    const slot = await render({
      "health.get": () => {
        reads += 1;
        return reads === 1 ? view() : new Promise<HealthGetOutput>((resolve) => (releaseRefetch = resolve));
      },
      "transfer.start": start,
    });
    const press = await slot.findByRole("button", { name: "Перенести в новый тред" });
    fireEvent.click(press);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(reads).toBe(2));
    // The write has returned; the refetch has not: a second press must still do nothing.
    expect((slot.getByRole("button", { name: "Перенести в новый тред" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: "Перенести в новый тред" }));
    expect(start).toHaveBeenCalledTimes(1);
    releaseRefetch(view({ transfer: transfer({ step: "spawning" }) }));
    await slot.findByText("Создаётся новый тред…");
    slot.lifecycle.unmount();
  });

  it("enables the buttons again after the refetch of a refused write", async () => {
    const slot = await render({
      "health.get": () => view(),
      "transfer.start": () => {
        throw new Error("Тред занят");
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Перенести в новый тред" }));
    await slot.findByText("Тред занят");
    await waitFor(() =>
      expect((slot.getByRole("button", { name: "Перенести в новый тред" }) as HTMLButtonElement).disabled).toBe(false),
    );
    slot.lifecycle.unmount();
  });

  it("clears a shown refusal when the refetch brings a different transfer step", async () => {
    let reads = 0;
    const slot = await render({
      "health.get": () => {
        reads += 1;
        return reads === 1 ? view() : view({ transfer: transfer({ step: "spawning" }) });
      },
      "transfer.start": () => {
        throw new Error("Тред занят");
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Перенести в новый тред" }));
    expect(await slot.findByText("Создаётся новый тред…")).toBeTruthy();
    expect(slot.queryByText("Тред занят")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("renders nothing for a healthy thread and while the read fails", async () => {
    const quiet = await render({ "health.get": () => view({ diagnosis: healthy }) });
    await waitFor(() => expect(quiet.inspection.rpcCalls).toHaveLength(1));
    expect(quiet.container.innerHTML).toBe("");
    quiet.lifecycle.unmount();
    const broken = await render({
      "health.get": () => {
        throw new Error("down");
      },
    });
    await waitFor(() => expect(broken.inspection.rpcCalls).toHaveLength(1));
    expect(broken.container.innerHTML).toBe("");
    broken.lifecycle.unmount();
  });

  it("does not read anything outside a thread", async () => {
    const get = vi.fn(() => view());
    const slot = await render({ "health.get": get }, { composer: { scope: { kind: "new-thread", projectId: null } } });
    expect(slot.container.innerHTML).toBe("");
    expect(get).not.toHaveBeenCalled();
    slot.lifecycle.unmount();
  });

  const infoTab = {
    open: true,
    selectedKey: "files",
    tabs: [
      { key: "files", title: "Файлы", status: null, closable: true, detail: { kind: "file", path: "/a" } },
      { key: "info-1", title: "Info", status: null, closable: false, detail: { kind: "info" } },
    ],
  } as const;

  it("«Подробнее» selects the Info tab when it is open", async () => {
    const selectTab = vi.fn(() => true);
    const slot = await render(
      { "health.get": () => view() },
      { experimental_panel: { selectTab }, experimental_panelTabs: infoTab },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Подробнее" }));
    expect(selectTab).toHaveBeenCalledWith("info-1");
    slot.lifecycle.unmount();
  });

  it("«Подробнее» leaves the panel alone when Info is not open", async () => {
    const selectTab = vi.fn(() => true);
    const slot = await render(
      { "health.get": () => view() },
      { experimental_panel: { selectTab }, experimental_panelTabs: { open: false, selectedKey: null, tabs: [] } },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Подробнее" }));
    expect(selectTab).not.toHaveBeenCalled();
    expect(slot.getByRole("table")).toBeTruthy();
    slot.lifecycle.unmount();
  });
});

describe("the Info section", () => {
  async function render(handlers: Record<string, unknown>) {
    const app = await load();
    const section = app.threadInfoSections[0]!;
    return renderSlot(
      section,
      { threadId: "thr_a", projectId: "prj_a", environment: null },
      { rpc: handlers as never },
    );
  }

  it("is framed by the host as «Здоровье треда» and shows the signs", async () => {
    const slot = await render({ "health.get": () => view() });
    expect(await slot.findByText("Перегружен")).toBeTruthy();
    expect(slot.getByText("Здоровье треда")).toBeTruthy();
    expect(slot.getByRole("table", { name: "Признаки" })).toBeTruthy();
    expect(slot.inspection.rpcCalls[0]).toEqual({ method: "health.get", input: { threadId: "thr_a" } });
    slot.lifecycle.unmount();
  });

  it("starts a transfer from the section", async () => {
    const start = vi.fn(() => transfer({ step: "spawning" }));
    const slot = await render({ "health.get": () => view({ diagnosis: healthy }), "transfer.start": start });
    fireEvent.click(await slot.findByRole("button", { name: "Перенести в новый тред" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    slot.lifecycle.unmount();
  });

  it("says the data is unavailable when the read fails", async () => {
    const slot = await render({
      "health.get": () => {
        throw new Error("down");
      },
    });
    expect(await slot.findByText("Данные о здоровье треда недоступны.")).toBeTruthy();
    slot.lifecycle.unmount();
  });
});
