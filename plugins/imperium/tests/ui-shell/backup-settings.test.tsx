// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BackupStartupGate } from "../../src/ui/owner/backup-startup.tsx";
import { BackupSettings } from "../../src/ui/owner/backup-settings.tsx";
import type { BackupPort } from "../../src/ui/rpc/backup-port.ts";
import { buttonNamed, click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

it("показывает каталог и проверенную копию, выбирает только совместимую схему и перечитывает список", async () => {
  const list = vi.fn<BackupPort["list"]>().mockResolvedValue({ ok: true, value: { path: "/tmp/snapshots", copies: [
    { name: "снимок.db", at: 1767225600000, compatible: true },
    { name: "старый.db", at: 1767139200000, compatible: false },
    { name: "страховка.db", at: 1767225601000, compatible: false, damaged: true },
  ] } });
  const make = vi.fn<BackupPort["make"]>().mockResolvedValue({ ok: true });
  const restore = vi.fn<BackupPort["restore"]>().mockResolvedValue({ ok: true });
  mount(<BackupSettings port={{ list, make, restore }} />);
  await until(() => expect(document.body.textContent).toContain("/tmp/snapshots"));
  await click(buttonNamed("Сделать сейчас"));
  expect(make).toHaveBeenCalledTimes(1);
  await click(buttonNamed("Восстановить…"));
  expect(document.body.textContent).toContain("Другая версия схемы");
  expect(document.body.textContent).toContain("Страховочная копия повреждена");
  await click(buttonNamed("Восстановить эту копию"));
  expect(restore).toHaveBeenCalledExactlyOnceWith("снимок.db");
  expect(list).toHaveBeenCalledTimes(3);
});

it("блокировка копии показывает только причину, каталог и повтор", async () => {
  const state = { issue: "Не удалось записать копию.", path: "/tmp/копии" };
  const read = vi.fn(async () => state);
  const retry = vi.fn(async () => null);
  mount(<BackupStartupGate port={{ read, retry }}><p>Заявки</p></BackupStartupGate>);
  await until(() => expect(document.querySelector('[role="status"]')?.textContent).toBe("Не удалось записать копию. /tmp/копии Повторить"));
  expect(document.body.textContent).not.toContain("Заявки");
  await click(buttonNamed("Повторить"));
  await until(() => expect(document.body.textContent).toContain("Заявки"));
  expect(retry).toHaveBeenCalledTimes(1);
});

it.each([
  [2_147_483_648, "Размер базы: 2 ГиБ"],
  [3_221_225_472, "База выросла до 3 ГиБ"],
])("показывает размер базы %i и копий без тревоги", async (databaseBytes, label) => {
  const list = vi.fn<BackupPort["list"]>().mockResolvedValue({ ok: true, value: {
    path: "/tmp/snapshots", copies: [], sizes: { databaseBytes, backups: {
      totalBytes: 536_870_912, oldest: { at: 1767225600000, bytes: 268_435_456 },
    } },
  } });
  mount(<BackupSettings port={{ list, make: vi.fn(), restore: vi.fn() }} />);
  await until(() => expect(document.body.textContent).toContain(label));
  expect(document.body.textContent).toContain("Все копии: 512 МиБ");
  expect(document.body.textContent).toContain("Самая старая копия: 256 МиБ");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("скачивает экспорт заявки браузером из того же раздела настроек", async () => {
  const list = vi.fn<BackupPort["list"]>().mockResolvedValue({ ok: true, value: { path: "/tmp/snapshots", copies: [] } });
  const exportList = vi.fn(async () => ({ ok: true as const, value: {
    projects: [{ id: "p", title: "Маяк" }], requests: [{ id: "c", title: "Заявка №1" }],
  } }));
  const file = {
    format: "imperium-export-v1", scope: { scope: "request", id: "c" }, sha256: "1".repeat(64),
    requests: [{ request: { id: "c", state: "active", createdAt: 1, title: "Заявка" },
      checkResults: [{ runId: "check", result: "fail", text: "Условие", reason: "Не выполнена проверка" }],
      executions: [{ model: "model.code", provider: "provider.code", config: [
        { path: ["model"], name: "providerId", value: "config.code" },
        { path: [], name: "id", value: "internal-id" },
      ] }],
    }], skipped: [{ id: "skip", title: "Пропущена", reason: "Данные повреждены" }],
  };
  const makeExport = vi.fn(async () => ({ ok: true as const, value: { name: "imperium-c.json", content: JSON.stringify(file) } }));
  const download = vi.fn(async (_name: string, _content: string) => true);
  const port = { list, make: async () => ({ ok: true as const }), restore: async () => ({ ok: true as const }), transfer: { list: exportList, make: makeExport, download } };
  mount(<BackupSettings port={port} />);
  await click(buttonNamed("Экспортировать…"));
  await until(() => expect(document.body.textContent).toContain("Заявка №1"));
  const request = document.querySelector<HTMLSelectElement>('select[aria-label="Заявка или проект"]')!;
  const choice = Array.from(request.options).find(({ textContent }) => textContent === "Заявка №1")!;
  await act(async () => {
    request.value = choice.value;
    request.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(buttonNamed("Скачать файл")).toBeUndefined();
  await click(buttonNamed("Просмотреть содержимое"));
  await until(() => expect(document.body.textContent).toContain("В файл войдут тексты заявки"));
  const strings = new Set<string>();
  JSON.stringify(file, (_key, value: unknown) => {
    if (typeof value === "string") strings.add(value);
    return value;
  });
  for (const structural of ["imperium-export-v1", "request", "c", "1".repeat(64), "active", "check", "fail",
    "model", "providerId", "id", "internal-id", "skip"]) strings.delete(structural);
  const visible = new Set(Array.from(document.querySelectorAll("details ol li"), (row) => row.textContent));
  expect(visible).toEqual(strings);
  expect([...visible].sort()).toEqual([
    "config.code", "model.code", "provider.code", "Данные повреждены", "Заявка", "Не выполнена проверка", "Пропущена", "Условие",
  ]);
  expect(download).not.toHaveBeenCalled();
  await click(buttonNamed("Скачать файл"));
  expect(makeExport).toHaveBeenCalledExactlyOnceWith({ scope: "request", id: "c" });
  expect(download).toHaveBeenCalledExactlyOnceWith("imperium-c.json", JSON.stringify(file));
});

it("импортированная заявка читается как текст и не предлагает запустить работу", async () => {
  const title = "<script>заявка</script>";
  const goal = "<img src=x onerror=alert(1)> https://example.invalid/";
  const read = vi.fn(async () => ({ ok: true as const, value: {
    request: { id: "c", title, goal, state: "active", createdAt: 1, updatedAt: 1 }, project: null, run: null,
    cards: [], dependencies: [], contracts: [], requirements: [], requirementLinks: [],
    requirementHistory: [], plans: [], decisions: [], checks: [], checkResults: [], acceptance: [], stageChecks: [],
    evidence: [], pipelines: [], roles: [], profiles: [], executions: [], artifacts: [], files: [], journal: [],
    missing: [], questions: [], ownerNotes: [], specialists: [], changes: [],
  } }));
  const remove = vi.fn(async () => ({ ok: true as const, value: null }));
  const importer = {
    list: async () => ({ ok: true as const, value: { requests: [{ id: "c", title }], next: null } }),
    read, remove,
    upload: async () => ({ ok: false as const, error: { code: "unused", message: "Тест открывает историю." } }),
    preview: async () => ({ ok: false as const, error: { code: "unused", message: "Тест открывает историю." } }),
    apply: async () => ({ ok: true as const, value: { imported: 0, skipped: 0 } }),
  };
  const port = {
    list: async () => ({ ok: true as const, value: { path: "/tmp/snapshots", copies: [] } }),
    make: async () => ({ ok: true as const }), restore: async () => ({ ok: true as const }), importer,
  };
  mount(<BackupSettings port={port} />);
  await click(buttonNamed("Импортированные заявки"));
  await until(() => expect(buttonNamed(title)).toBeDefined());
  await click(buttonNamed(title));
  await until(() => expect(document.body.textContent).toContain(goal));
  expect(document.body.textContent).toContain("Импортирована");
  expect(document.body.querySelector("script,img,a")).toBeNull();
  expect(buttonNamed("Отдать в работу")).toBeUndefined();
  await click(buttonNamed("Удалить импортированную заявку"));
  expect(remove).not.toHaveBeenCalled();
  await click(buttonNamed("Подтвердить удаление"));
  expect(remove).toHaveBeenCalledExactlyOnceWith("c");
});
