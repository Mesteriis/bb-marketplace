// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { FileViewer } from "./viewer.tsx";

vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_Icon: () => null }));
afterEach(cleanup);
const choice = { key: "owner.fx/fx", extensionId: "owner.fx", viewerId: "fx", version: "1.0.0", priority: 100, title: "FX" };
const first = { kind: "message", tone: "info", text: "First" } as const;
const second = { kind: "message", tone: "info", text: "Second" } as const;
const third = { kind: "message", tone: "info", text: "Third" } as const;
type Api = ComponentProps<typeof FileViewer>["api"];

function setup({ open, window }: Partial<Api> = {}) {
  const api = {
    open: vi.fn<Api["open"]>(open ?? (async () => ({ kind: "extension", docId: "first", selected: choice, choices: [choice], size: "12288", total: 3, window: [first] }))),
    window: vi.fn<Api["window"]>(window ?? (async (_id, from) => ({ from, total: 3, window: [second] }))),
    close: vi.fn(async () => {}), builtin: vi.fn(), native: vi.fn(() => false),
  };
  render(<FileViewer file={{ endpoint: "host:test", path: { segments: [{ t: "sample.fx" }] } }} api={api} close={() => {}} />);
  return api;
}

test("вытеснение 65-м документом SDK оставляет запрошенное окно", async () => {
  const api = setup({
    open: async (_ref, _key, _estimateId, resumeDocId) => ({
      kind: "extension", docId: resumeDocId === "first" ? "replacement" : "first", canResume: true,
      selected: choice, choices: [choice], size: "12288", total: 3, window: [first],
    }),
    window: async (docId, from) => {
      if (docId === "first" && from === 2) throw Object.assign(new Error("Document is closed"), { code: "not_found" });
      return { from, total: 3, window: [from === 1 ? second : third] };
    },
  });
  await screen.findByText("First");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  await screen.findByText("Second");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  await screen.findByText("Third");
  expect(api.open.mock.calls[1]?.slice(1)).toEqual(["owner.fx/fx", undefined, "first"]);
  expect(api.window.mock.calls).toEqual([["first", 1, 500], ["first", 2, 500], ["replacement", 2, 500]]);
});

test("простой 60 с переоткрывает подтверждённый документ с его бюджетом", async () => {
  const estimateId = "a50735ff-68e4-41b8-b39c-820b8f6f5ecf";
  const api = setup({
    open: async (...args) => {
      if (args[2] || args.at(3) === "approved") return {
        kind: "extension", docId: args[2] ? "approved" : "resumed", selected: choice,
        choices: [choice], size: "2097152", total: 3, window: [first], canResume: true,
      };
      return { kind: "consent", selected: choice, choices: [choice], size: "2097152", estimateId, bytesPlanned: "2097152" };
    },
    window: async (docId, from) => {
      if (docId === "approved") throw Object.assign(new Error(JSON.stringify({
        code: "not_found", message: "Viewer document expired", retryable: false,
      })), { code: "not_found" });
      return { from, total: 3, window: [second] };
    },
  });
  await screen.findByRole("button", { name: "Подтвердить чтение" });
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить чтение" }));
  await screen.findByText("First");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  await screen.findByText("Second");
  expect(api.open.mock.calls[2]?.slice(1)).toEqual(["owner.fx/fx", undefined, "approved"]);
  expect(api.window.mock.calls).toEqual([["approved", 1, 500], ["resumed", 1, 500]]);
  expect(api.close).not.toHaveBeenCalledWith("approved");
});

test("повторный not_found оставляет кнопку Повторить и не зацикливает переоткрытие", async () => {
  const api = setup({ window: async () => { throw Object.assign(new Error("Expired"), { code: "not_found" }); } });
  await screen.findByText("First");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  expect(within(await screen.findByRole("alert")).getByRole("button", { name: "Повторить" })).toBeDefined();
  expect(api.open).toHaveBeenCalledTimes(2);
  expect(api.window).toHaveBeenCalledTimes(2);
});

test("пустой префикс с положительным total догружает окно 0", async () => {
  const api = setup({
    open: async () => ({ kind: "extension", docId: "empty-prefix", selected: choice, choices: [choice], size: "12288", total: 3, window: [] }),
  });
  await screen.findByText("Second");
  expect(api.window.mock.calls).toEqual([["empty-prefix", 0, 500]]);
  expect(screen.queryByText("Документ пуст")).toBeNull();
});

test("просмотр занимает страницу, диалог открывается только для выбора", async () => {
  setup();
  await screen.findByText("First");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("main", { name: "Просмотр" })).toBeDefined();
  expect(screen.getByText("12 КиБ · режим чтения")).toBeDefined();
  expect(screen.getByText("Блоки 1–1 из 3")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Открыть с помощью…" }));
  expect(screen.getByRole("dialog", { name: "Открыть с помощью" })).toBeDefined();
});

test("Назад возвращается к началу предыдущего короткого окна", async () => {
  const api = setup({
    open: async () => ({ kind: "extension", docId: "short", selected: choice, choices: [choice], size: "12288", total: 1000, window: [first, first, first] }),
    window: async (_docId, from) => ({ from, total: 1000, window: [from === 3 ? second : third] }),
  });
  await screen.findAllByText("First");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  await screen.findByText("Second");
  fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
  await screen.findByText("Third");
  fireEvent.click(screen.getByRole("button", { name: "Назад" }));
  await waitFor(() => expect(api.window.mock.calls).toEqual([["short", 3, 500], ["short", 4, 500], ["short", 3, 500]]));
  await screen.findByText("Second");
});

test("счётчик различает строки и блоки", async () => {
  setup({ open: async () => ({
    kind: "extension", docId: "text", selected: choice, choices: [choice], size: "12288", total: 10, totalLines: 123,
    window: [{ kind: "text", firstLine: 41, lines: ["aa", "bb", "cc"] }],
  }) });
  expect(await screen.findByText("Строки 41–43 из 123")).toBeDefined();
});

test("подтверждение отправляет оценку только явным действием владельца", async () => {
  const estimateId = "a50735ff-68e4-41b8-b39c-820b8f6f5ecf";
  const api = setup({
    open: async (_ref, _key, confirmed) => confirmed
      ? { kind: "extension", docId: "confirmed", size: "2097152", selected: choice, choices: [choice], total: 3, window: [first] }
      : { kind: "consent", selected: choice, choices: [choice], size: "2097152", estimateId, bytesPlanned: "2097152" },
  });
  expect(await screen.findByText("Прочитать сверх 1 МиБ, до размера файла 2 МиБ.")).toBeDefined();
  expect(api.open).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить чтение" }));
  await screen.findByText("First");
  expect(api.open.mock.calls[1]?.slice(1)).toEqual(["owner.fx/fx", "a50735ff-68e4-41b8-b39c-820b8f6f5ecf"]);
});

test("Повторить сохраняет явно выбранный просмотрщик после ошибки открытия", async () => {
  const alternative = { ...choice, key: "owner.other/fx", extensionId: "owner.other", title: "Other" };
  const api = setup({
    open: async (_file, key) => {
      if (key === "owner.other/fx") throw new Error(JSON.stringify({
        code: "extension_failed", reason: "timeout", message: "Timeout", retryable: true,
      }));
      return { kind: "extension", docId: "first", selected: choice, choices: [choice, alternative], size: "12288", total: 3, window: [first] };
    },
  });
  await screen.findByText("First");
  fireEvent.click(screen.getByRole("button", { name: "Открыть с помощью…" }));
  const chooser = screen.getByRole("dialog", { name: "Открыть с помощью" });
  fireEvent.click(within(chooser).getByRole("button", { name: /Other/ }));
  fireEvent.click(within(chooser).getByRole("button", { name: "Открыть" }));
  fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(api.open.mock.calls.map(([, key]) => key)).toEqual([
    undefined, "owner.other/fx", "owner.other/fx",
  ]));
});
