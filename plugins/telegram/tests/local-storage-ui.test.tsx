// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { StorageActions, StorageCommand, StorageSummary } from "../src/core/local-storage.ts";
import { CacheSettings } from "../src/ui/cache-settings.tsx";
import { ChatArchive, LocalStorageSettings } from "../src/ui/history-storage.tsx";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

const base: StorageSummary = { cacheMb: 64, mediaMb: 512, paused: false, cacheBytes: 512, cacheMessages: 2, archives: [] };
const archive = { id: "42", name: "Fixture", messages: 987, bytes: 2048, enabled: true, media: false,
  state: "partial" as const, mediaBytes: 0, mediaPending: 2, mediaBlocked: 0 };
function fixture(initial = base) {
  let data = initial;
  const actions = {
    status: vi.fn(async () => data),
    change: vi.fn(async (command: StorageCommand): Promise<StorageSummary> => {
      if (command.action === "limits") data = { ...data, paused: command.paused, cacheMb: command.cacheMb, mediaMb: command.mediaMb };
      if (command.action === "clearCache") data = { ...data, cacheBytes: 0, cacheMessages: 0 };
      if (command.action === "configure") data = { ...data, archives: [{ ...archive, enabled: command.enabled, media: command.media,
        state: command.enabled ? "partial" : "stopped" }] };
      if (command.action === "remove") data = { ...data, archives: [] };
      return data;
    }),
  } satisfies StorageActions;
  return actions;
}

test("chat details opt in separately to archive and media, and disabling retains the archive", async () => {
  const actions = fixture();
  const view = render(<TelegramPage live={{
    chats: [{ id: "42", name: "Fixture", initials: "F", color: "#246dbd", subtitle: "Group", messages: [] }],
    folders: [], list: "main", selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    findChats: async () => [], loadHistory: async () => ({ messages: [], before: null }),
    sendText: async () => ({ state: "failed" }), storage: actions,
  }} />);
  fireEvent.click(view.getByRole("button", { name: /Fixture/ }));
  const dialog = view.container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  expect(actions.status).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Chat details" }));
  fireEvent.click(view.getByText("Chat settings"));
  const save = await view.findByLabelText("Keep full history on this device");
  expect(actions.change).not.toHaveBeenCalled();
  expect(view.queryByLabelText("Download attachments too")).toBeNull();
  fireEvent.click(save);
  await view.findByText(/987 messages/);
  expect(actions.change).toHaveBeenLastCalledWith({ action: "configure", id: "42", enabled: true, media: false });
  fireEvent.click(view.getByLabelText("Download attachments too"));
  await view.findByText(/2 pending/);
  expect(actions.change).toHaveBeenLastCalledWith({ action: "configure", id: "42", enabled: true, media: true });
  fireEvent.click(save);
  await view.findByText("Stopped");
  expect(actions.change).toHaveBeenLastCalledWith({ action: "configure", id: "42", enabled: false, media: false });
  expect(view.getByText(/987 messages/)).toBeTruthy();
  view.unmount();
});

test("global controls are lazy, keep limits on pause, clear only the cache and require explicit archive deletion", async () => {
  const actions = fixture({ ...base, archives: [archive] });
  const info = async () => ({ bytes: 0, limitMiB: 512 });
  const view = render(<CacheSettings historyStorage={<LocalStorageSettings actions={actions} />}
    workspace={{ back: () => {}, agents: null, desktopAlerts: null, language: null }}
    read={info} clear={info} setLimit={info} />);
  expect(actions.status).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Media and storage" }));
  await view.findByText("Fixture");
  fireEvent.click(view.getByText("Pause archiving"));
  await view.findByText("Resume archiving");
  expect(actions.change).toHaveBeenLastCalledWith({ action: "limits", cacheMb: 64, mediaMb: 512, paused: true });
  const cache = view.getByLabelText("Recent messages (MiB)");
  fireEvent.change(cache, { target: { value: "0" } });
  expect(view.getByText("Save limits")).toHaveProperty("disabled", true);
  fireEvent.change(cache, { target: { value: "16" } });
  fireEvent.change(view.getByLabelText("Archive attachments (MiB)"), { target: { value: "128" } });
  fireEvent.click(view.getByText("Save limits"));
  await waitFor(() => expect(actions.change).toHaveBeenLastCalledWith({ action: "limits", cacheMb: 16, mediaMb: 128, paused: true }));
  await waitFor(() => expect(view.getByText("Clear recent messages")).toHaveProperty("disabled", false));
  fireEvent.click(view.getByText("Clear recent messages"));
  await view.findByText(/0 messages/);
  expect(actions.change).toHaveBeenLastCalledWith({ action: "clearCache" });
  fireEvent.click(view.getByText("Delete archive"));
  fireEvent.click(view.getByText("Cancel"));
  expect(actions.change).toHaveBeenCalledTimes(3);
  fireEvent.click(view.getByText("Delete archive"));
  fireEvent.click(view.getByText("Confirm deletion"));
  await waitFor(() => expect(view.queryByText("Fixture")).toBeNull());
  expect(actions.change).toHaveBeenLastCalledWith({ action: "remove", id: "42", confirmed: true });
  view.unmount();
});

test("storage errors are recoverable and a protected chat cannot opt in", async () => {
  const actions = fixture();
  actions.status.mockRejectedValueOnce(new Error("Private diagnostic"));
  const view = render(<TelegramLocaleProvider preference="ru"><ChatArchive id="42" actions={actions} /></TelegramLocaleProvider>);
  expect((await view.findByRole("alert")).textContent).not.toContain("Private diagnostic");
  fireEvent.click(view.getByText("Повторить"));
  const checkbox = await view.findByLabelText("Хранить всю переписку на этом устройстве");
  actions.change.mockRejectedValueOnce(new Error("Private diagnostic"));
  await act(async () => fireEvent.click(checkbox));
  expect(checkbox).toHaveProperty("checked", false);
  expect(view.getByRole("alert").textContent).not.toContain("Private diagnostic");
  view.rerender(<ChatArchive key="43" id="43" actions={actions} restricted />);
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.getByText(/protected chat/)).toBeTruthy();
  expect(actions.status).toHaveBeenCalledTimes(2);
  view.unmount();
});
