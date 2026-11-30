// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InstalledExtension } from "../core/wire/rpc.ts";
import { extensionProblem, type ExtensionActions } from "./extension-actions.ts";

vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_Icon: () => null }));
import { ExtensionsPage as Page } from "./extensions.tsx";

const sample: InstalledExtension = {
  id: "local.binary-viewer", version: "1.4.0", dir: "/installed/binary-viewer", sha256Manifest: "a".repeat(64),
  source: { kind: "git", url: "https://git.example.test/binary.git", ref: "main", commit: "12".repeat(20), refType: "branch", mutable: true },
  state: "disabled", active: true, installedAt: "2026-11-30T00:00:00Z",
  manifest: {
    id: "local.binary-viewer", name: "Разбор бинарников", version: "1.4.0", author: "Автор",
    description: "Демонстрационный пакет", api: "1.x", entry: { kind: "node", main: "bin/viewer.mjs" },
    contributes: {}, permissions: ["read", "network"],
  },
};

function fixture(extensions: InstalledExtension[] = [sample]) {
  const list = vi.fn<ExtensionActions["list"]>().mockResolvedValue({ extensions, recovery: { status: "ready" } });
  const actions = {
    list, inspectSource: vi.fn<ExtensionActions["inspectSource"]>(), install: vi.fn<ExtensionActions["install"]>(),
    update: vi.fn<ExtensionActions["update"]>(), confirmModified: vi.fn<ExtensionActions["confirmModified"]>(),
    enable: vi.fn().mockResolvedValue({ ...sample, state: "enabled" }), disable: vi.fn().mockResolvedValue(sample),
    remove: vi.fn().mockResolvedValue({}), rollback: vi.fn().mockResolvedValue(sample),
    journal: vi.fn().mockResolvedValue({ lines: [
      { version: "1.4.0", source: "host", text: "Перезапуск" },
      { version: "1.4.0", source: "stderr", text: "Диагностика" },
      { version: "1.4.0", source: "stdout", text: "Готов" },
    ], recovery: { status: "ready" } }),
    retryRecovery: vi.fn().mockResolvedValue({ recovery: { status: "ready" } }),
  } satisfies ExtensionActions;
  return actions;
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("показывает источник, версию, состояние, совместимость и объявленные права", async () => {
  render(<Page actions={fixture()} onBack={() => {}} />);
  const row = await screen.findByRole("row", { name: /Разбор бинарников/ });
  expect(row.textContent).toContain("1.4.0");
  expect(row.textContent).toContain("Отключено");
  expect(screen.getByText("https://git.example.test/binary.git")).toBeTruthy();
  expect(screen.getByText("1212121212121212121212121212121212121212")).toBeTruthy();
  expect(screen.getByText("main")).toBeTruthy();
  expect(screen.getByText("Изменяемый ref (ветка)")).toBeTruthy();
  expect(screen.getByText("Чтение через host.read, сеть")).toBeTruthy();
  expect(screen.getByText("Доверенное: Commander не ограничивает его код")).toBeTruthy();
  expect(screen.getByText("API манифеста совместим")).toBeTruthy();
});

it("показывает причину несовместимости и скрывает включение", async () => {
  render(<Page actions={fixture([{ ...sample, state: "incompatible", manifest: { ...sample.manifest, api: "2.x" } }])} onBack={() => {}} />);
  expect(await screen.findByText("Требуется API 2.x")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Включить" })).toBeNull();
});

it("передаёт id в журнал и показывает все метки из ответа", async () => {
  const actions = fixture();
  render(<Page actions={actions} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Журнал" }));
  const list = await screen.findByRole("list", { name: "События процесса" });
  expect(within(list).getAllByRole("listitem").map((line) => line.textContent)).toEqual([
    "1.4.0 host · Перезапуск", "1.4.0 stderr · Диагностика", "1.4.0 stdout · Готов",
  ]);
  expect(actions.journal).toHaveBeenCalledWith("local.binary-viewer");
});

it("повторяет восстановление только при отказе хранилища", async () => {
  const actions = fixture();
  actions.list.mockResolvedValueOnce({ extensions: [sample], recovery: { status: "failed", reason: "busy_timeout" } });
  render(<Page actions={actions} onBack={() => {}} />);
  expect(await screen.findByText("Восстановление хранилища не завершилось")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("button", { name: "Включить" })).toHaveProperty("disabled", false);
  expect(actions.retryRecovery).toHaveBeenCalledOnce();
});

it.each([
  ["disabled", "Включить", "enable"],
  ["enabled", "Отключить", "disable"],
  ["disabled", "Откатить…", "rollback"],
  ["disabled", "Удалить…", "remove"],
] as const)("передаёт id при действии %s → %s", async (state, label, action) => {
  const actions = fixture([{ ...sample, state }, { ...sample, version: "1.3.0", active: false }]);
  render(<Page actions={actions} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: label }));
  if (action === "rollback" || action === "remove") {
    expect(actions[action]).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: action === "rollback" ? "Откатить" : "Удалить" }));
  }
  expect(actions[action]).toHaveBeenCalledWith("local.binary-viewer");
});

it("показывает загрузку, ошибку чтения и пустой список после повтора", async () => {
  const actions = fixture([]);
  actions.list.mockRejectedValueOnce(new Error("unavailable"));
  render(<Page actions={actions} onBack={() => {}} />);
  expect(screen.getByText("Загружаем расширения…")).toBeTruthy();
  expect(await screen.findByText("Список расширений недоступен")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Расширений пока нет")).toBeTruthy();
});

it("передаёт Git ref на проверку и оставляет форму открытой при отказе", async () => {
  const actions = fixture();
  const inspectSource = vi.fn().mockResolvedValue({ status: "refused", refusal: {
    code: "limit_exceeded", reason: "total_bytes", message: "Package exceeded the byte limit", retryable: false,
  } });
  render(<Page actions={{ ...actions, inspectSource }} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Установить…" }));
  const dialog = screen.getByRole("dialog", { name: "Установка расширения" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Git" }));
  fireEvent.change(within(dialog).getByLabelText("URL репозитория"), { target: { value: "https://git.example.test/elf.git" } });
  fireEvent.change(within(dialog).getByLabelText("Ref"), { target: { value: "v1.0.2" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Проверить пакет" }));
  expect(inspectSource).toHaveBeenCalledWith({ kind: "git", url: "https://git.example.test/elf.git", ref: "v1.0.2" });
  const error = await within(dialog).findByRole("alert");
  expect(error.textContent).toContain("Превышен лимит количества файлов или распакованного объёма.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Изменить источник" }));
  expect(within(dialog).getByLabelText("Ref")).toHaveProperty("value", "v1.0.2");
});

it("при pending показывает восстановление без повтора и блокирует изменение пакетов", async () => {
  const actions = fixture();
  actions.list.mockResolvedValue({ extensions: [sample], recovery: { status: "pending" } });
  render(<Page actions={actions} onBack={() => {}} />);
  expect(await screen.findByText("Восстанавливаем хранилище расширений…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  expect(screen.getByRole("button", { name: "Включить" })).toHaveProperty("disabled", true);
});


it.each([
  [{ code: "invalid_archive", message: "Extension manifest is missing" }, "Манифест пакета не прошёл проверку."],
  [{ code: "invalid_archive", message: "Extension file limit exceeded" }, "Превышен лимит количества файлов или распакованного объёма."],
  [{ code: "invalid_archive", message: "Unsafe extension ZIP entry path", reason: "bad_range" }, "В пакете есть абсолютный путь или элемент, который выходит за пределы пакета."],
  [{ code: "invalid_archive", message: "Extension symlink leaves the package" }, "Символическая ссылка выходит за пределы пакета или содержит недопустимый путь."],
  [{ code: "invalid_archive", message: "Extension package has no binary for this platform" }, "В пакете нет бинаря для платформы сервера Commander."],
  [{ code: "already_exists", message: "Extension owner.echo is already installed" }, "Расширение уже установлено. Для новой версии используйте «Обновить»."],
  [{ code: "already_exists", message: 'Provider kind "git-tree" is already declared by owner.echo' }, "Вид провайдера уже зарегистрирован другим расширением."],
  [{ code: "limit_exceeded", reason: "too_many_extension_inspections" }, "Уже готовятся четыре проверки расширений. Повторите после завершения одной из них."],
  [{ code: "extension_failed", reason: "store_busy" }, "Хранилище расширений занято. Повторите действие после восстановления."],
] as const)("показывает отказ пакета безопасным текстом для %j", (detail, message) => {
  expect(extensionProblem(new Error(JSON.stringify(detail)))).toBe(message);
});

const ready = {
  status: "ready", token: "ca".repeat(32), manifest: sample.manifest,
  permissions: ["read"], contributes: {}, platform: { platform: "darwin", arch: "arm64", available: true },
  apiCompatible: true,
} as const;

it.each([
  ["Установить…", "Установить", "install", ["ca".repeat(32)]],
  ["Обновить…", "Установить обновление", "update", ["local.binary-viewer", "ca".repeat(32)]],
] as const)("проверяет источник перед действием «%s» и публикует только по токену", async (open, confirm, action, args) => {
  const api = { ...fixture(), inspectSource: vi.fn().mockResolvedValue(ready), install: vi.fn().mockResolvedValue(sample), update: vi.fn().mockResolvedValue(sample) };
  render(<Page actions={api} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: open }));
  const dialog = within(screen.getByRole("dialog"));
  if (action === "install") {
    fireEvent.change(dialog.getByLabelText("Путь к каталогу на сервере Commander"), { target: { value: "/packages/binary" } });
  }
  fireEvent.click(dialog.getByRole("button", { name: "Проверить пакет" }));
  expect(await dialog.findByText("darwin-arm64", { exact: false })).toBeTruthy();
  expect(dialog.getByText("Доверенное: Commander не ограничивает его код")).toBeTruthy();
  expect(api[action]).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: confirm }));
  expect(api[action]).toHaveBeenCalledExactlyOnceWith(...args);
  expect(await dialog.findByText(action === "install" ? "Пакет установлен" : "Обновление установлено")).toBeTruthy();
});

it("при просроченном токене запрашивает новую проверку, сохраняя источник", async () => {
  const inspectSource = vi.fn().mockResolvedValue(ready);
  const install = vi.fn().mockRejectedValue(new Error(JSON.stringify({
    code: "not_found", message: "Extension inspection is expired or unavailable",
  })));
  render(<Page actions={{ ...fixture(), inspectSource, install }} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Установить…" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Путь к каталогу на сервере Commander"), { target: { value: "/packages/binary" } });
  fireEvent.click(dialog.getByRole("button", { name: "Проверить пакет" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Установить" }));
  const retry = await dialog.findByRole("button", { name: "Проверить заново" });
  expect(dialog.queryByRole("button", { name: "Установить" })).toBeNull();
  fireEvent.click(retry);
  expect(inspectSource.mock.calls.map(([source]) => source)).toEqual([
    { kind: "dir", path: "/packages/binary" }, { kind: "dir", path: "/packages/binary" },
  ]);
});

const modified: InstalledExtension = {
  ...sample, state: "modified", modified: {
    status: "differences", files: [{ path: "bin/viewer.mjs", kind: "changed", expected: "ab".repeat(32), actual: "cd".repeat(32) }],
    remaining: 3, reviewDigest: "aa".repeat(32),
  },
};

it("подтверждает только показанную сверку и оставляет пакет выключенным", async () => {
  const actions = fixture([modified]);
  const confirmModified = vi.fn().mockResolvedValue(sample);
  actions.list.mockResolvedValueOnce({ extensions: [modified], recovery: { status: "ready" } })
    .mockResolvedValue({ extensions: [sample], recovery: { status: "ready" } });
  render(<Page actions={{ ...actions, confirmModified }} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Проверить изменения" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("bin/viewer.mjs")).toBeTruthy();
  expect(dialog.getByText("cd".repeat(32))).toBeTruthy();
  expect(dialog.getByText("Ещё файлов с расхождениями: 3")).toBeTruthy();
  const confirm = dialog.getByRole("button", { name: "Подтвердить изменения" });
  expect(confirm).toHaveProperty("disabled", true);
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.click(confirm);
  expect(confirmModified).toHaveBeenCalledExactlyOnceWith("local.binary-viewer", "aa".repeat(32));
  expect(await screen.findByRole("button", { name: "Включить" })).toBeTruthy();
  expect(actions.enable).not.toHaveBeenCalled();
});

it.each([
  [{ status: "matches_after_change", files: [], remaining: 0, reviewDigest: "00".repeat(32) }, "Файлы снова совпадают", true],
  [{ status: "incomplete", files: [], remaining: 0, reason: "unsafe_package" }, "Сверка не завершена", false],
] as const)("показывает отдельное состояние сверки %j", async (report, heading, allowsConfirm) => {
  const actions = fixture([{ ...modified, modified: { ...report, files: [] } }]);
  render(<Page actions={actions} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Проверить изменения" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(heading)).toBeTruthy();
  expect(!!dialog.queryByRole("checkbox")).toBe(allowsConfirm);
});

it("через десять минут убирает кнопку установки и предлагает повторить проверку", async () => {
  vi.useFakeTimers();
  const api = { ...fixture([]), inspectSource: vi.fn().mockResolvedValue(ready) };
  render(<Page actions={api} onBack={() => {}} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Установить…" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Путь к каталогу на сервере Commander"), { target: { value: "/packages/binary" } });
  fireEvent.click(dialog.getByRole("button", { name: "Проверить пакет" }));
  await act(async () => {});
  expect(dialog.getByRole("button", { name: "Установить" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(599_999));
  expect(dialog.getByRole("button", { name: "Установить" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(dialog.queryByRole("button", { name: "Установить" })).toBeNull();
  expect(dialog.getByRole("button", { name: "Проверить заново" })).toBeTruthy();
  expect(api.install).not.toHaveBeenCalled();
});

it("после отказа по старому digest показывает новую сверку и снимает флажок", async () => {
  const later: InstalledExtension = { ...modified, modified: {
    status: "differences", files: [{ path: "new.mjs", kind: "added", actual: "ff".repeat(32) }],
    remaining: 0, reviewDigest: "bb".repeat(32),
  } };
  const api = fixture([modified]);
  api.list.mockResolvedValueOnce({ extensions: [modified], recovery: { status: "ready" } })
    .mockResolvedValue({ extensions: [later], recovery: { status: "ready" } });
  api.confirmModified.mockRejectedValueOnce(new Error(JSON.stringify({ code: "extension_failed", reason: "modified" })));
  render(<Page actions={api} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Проверить изменения" }));
  let dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.click(dialog.getByRole("button", { name: "Подтвердить изменения" }));
  expect(await screen.findByText("new.mjs")).toBeTruthy();
  dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("checkbox")).toHaveProperty("checked", false);
  expect(dialog.getByRole("button", { name: "Подтвердить изменения" })).toHaveProperty("disabled", true);
  expect(api.confirmModified).toHaveBeenCalledExactlyOnceWith("local.binary-viewer", "aa".repeat(32));
});

it("показывает результат обновления, даже когда повторное чтение списка завершилось ошибкой", async () => {
  const api = fixture();
  api.list.mockResolvedValueOnce({ extensions: [sample], recovery: { status: "ready" } })
    .mockRejectedValueOnce(new Error("fixture unavailable"));
  api.inspectSource.mockResolvedValue({ ...ready, permissions: ["read"], manifest: { ...sample.manifest, version: "1.5.0" } });
  api.update.mockResolvedValue({ ...sample, version: "1.5.0" });
  render(<Page actions={api} onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Обновить…" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Проверить пакет" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Установить обновление" }));
  await act(async () => {});
  expect(await screen.findByText("Установлена версия 1.5.0. Версия 1.4.0 доступна для отката.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Готово" }));
  expect(screen.getByText("Список расширений недоступен")).toBeTruthy();
});

it("показывает несовместимый API у изменённого пакета", async () => {
  const api = fixture([{ ...modified, manifest: { ...modified.manifest, api: "2.x" } }]);
  render(<Page actions={api} onBack={() => {}} />);
  const card = within(await screen.findByRole("complementary", { name: "Разбор бинарников" }));
  expect(card.getByText("Несовместимо")).toBeTruthy();
  expect(card.getByText("Требуется API 2.x")).toBeTruthy();
  expect(card.queryByText("API манифеста совместим")).toBeNull();
  expect(card.queryByRole("button", { name: "Включить" })).toBeNull();
});

it.each([
  ["unsafe_package", "В пакете есть небезопасные файлы или пути. Устраните причину и повторите сверку или удалите расширение."],
  ["read_failed", "Commander не смог прочитать все файлы. Повторите сверку или удалите расширение."],
] as const)("предлагает удалить расширение при незавершённой сверке %s", async (reason, hint) => {
  const api = fixture([{ ...modified, modified: { status: "incomplete", reason, files: [], remaining: 0 } }]);
  render(<Page actions={api} onBack={() => {}} />);
  expect(await screen.findByRole("button", { name: "Удалить…" })).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "Проверить изменения" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(hint)).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Подтвердить изменения" })).toBeNull();
});
