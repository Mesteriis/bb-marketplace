// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { List } from "../../src/ui/pipeline/list.tsx";
import { DeleteRequestMenu } from "../../src/ui/pipeline/delete-request.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("в меню законченной заявки показывает состав удаления, журнал и ветки", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const apply = vi.fn(async () => ({ deleted: 1 }));
  const port = { preview: async () => ({ rows: [
    { id: "c", title: "Тестовая", cards: 3, project: "p", projectTitle: "Маяк", state: "done", createdAt: 1767225600000 },
  ], fingerprint: "a".repeat(64) }), apply };
  await act(async () => root.render(<DeleteRequestMenu id="c" port={port} done={() => undefined} busy={false} />));
  const click = async (label: string) => {
    const button = Array.from(box.querySelectorAll("button")).find(node => node.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    expect(box.querySelector("summary")?.textContent).toBe("Управление");
    await act(async () => { box.querySelector<HTMLDetailsElement>("details")!.open = true; });
    await click("Удалить заявку");
    expect(box.querySelector("dialog")?.textContent).toContain("Тестовая");
    expect(box.querySelector("dialog")?.textContent).toContain("Карточек: 3");
    expect(box.textContent).toContain("Записи журнала остаются в базе для проверки её целостности, но не показываются");
    expect(box.textContent).toContain("Ветки Git остаются");
    expect(apply).not.toHaveBeenCalled();
    await click("Удалить");
    expect(apply).toHaveBeenCalledExactlyOnceWith(["c"], "a".repeat(64));
  } finally { act(() => root.unmount()); box.remove(); }
});

it("в списке можно отметить несколько заявок, в том числе старую кампанию", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const apply = vi.fn(async () => ({ deleted: 2 }));
  const port = { run: vi.fn(), deletion: { preview: async () => ({ rows: [
    { id: "a", title: "Готовая", cards: 2, project: "p", projectTitle: "Маяк", state: "done", createdAt: 1767225600000 },
    { id: "old", title: "Текущие задачи", cards: 1, project: "p", projectTitle: "Маяк", state: "active", createdAt: 1767312000000 },
  ], fingerprint: "b".repeat(64) }), apply } };
  await act(async () => root.render(<List rows={[]} pipes={[]} open={() => undefined}
    port={port} send={vi.fn()} busy={false} catalogFailed={false} create={() => undefined} />));
  try {
    const button = Array.from(box.querySelectorAll("button")).find(node => node.textContent === "Удалить несколько…");
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(box.querySelector("dialog")?.textContent).toContain("Текущие задачи");
    const boxes = Array.from(box.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]"));
    expect(boxes).toHaveLength(2);
    await act(async () => { boxes[0]!.click(); boxes[1]!.click(); });
    expect(box.querySelector("dialog")?.textContent).toContain("Карточек: 3");
    const submit = Array.from(box.querySelectorAll<HTMLButtonElement>("dialog button")).find(node => node.textContent === "Удалить выбранные");
    await act(async () => submit!.click());
    expect(apply).toHaveBeenCalledExactlyOnceWith(["a", "old"], "b".repeat(64));
  } finally { act(() => root.unmount()); box.remove(); }
});

it("одноимённые заявки различаются проектом, состоянием, датой и коротким номером", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const port = { run: vi.fn(), deletion: { preview: async () => ({
    rows: [
      { id: "first-a1234567", project: "p", title: "Итог", cards: 2, projectTitle: "Маяк", state: "done", createdAt: 1767225600000 },
      { id: "second-b2345678", project: "q", title: "Итог", cards: 2, projectTitle: "Порт", state: "stopped", createdAt: 1767312000000 },
    ], fingerprint: "a".repeat(64),
  }), apply: vi.fn() } };
  await act(async () => root.render(<List rows={[]} pipes={[]} open={() => undefined}
    port={port} send={vi.fn()} busy={false} catalogFailed={false} create={() => undefined} />));
  try {
    const button = Array.from(box.querySelectorAll("button")).find(node => node.textContent === "Удалить несколько…");
    await act(async () => button!.click());
    const rows = Array.from(box.querySelectorAll("dialog label"), node => node.textContent);
    expect(rows[0]).toContain("Маяк · Принята · 01.01.2026 · №a1234567");
    expect(rows[1]).toContain("Порт · Остановлена · 02.01.2026 · №b2345678");
  } finally { act(() => root.unmount()); box.remove(); }
});

it("при неполной архивации предупреждает об архивированных тредах и разрешает повторить удаление", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const port = { preview: async () => ({ rows: [
    { id: "c", title: "Тестовая", cards: 1, project: "p", projectTitle: "Маяк", state: "stopped", createdAt: 1767225600000 },
  ], fingerprint: "a".repeat(64) }), apply: vi.fn().mockRejectedValueOnce(Error("thread_archive_pending")).mockResolvedValueOnce({ deleted: 1 }) };
  const done = vi.fn();
  const click = async (label: string) => {
    const button = Array.from(box.querySelectorAll("button")).find(node => node.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<DeleteRequestMenu id="c" port={port} done={done} busy={false} />));
    await act(async () => { box.querySelector<HTMLDetailsElement>("details")!.open = true; });
    await click("Удалить заявку");
    await click("Удалить");
    expect(box.querySelector("[role=alert]")?.textContent)
      .toBe("Не удалось завершить архивацию тредов заявки. Часть тредов может уже быть в архиве BB. Удаление можно повторить.");
    await click("Удалить");
    expect(done).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); box.remove(); }
});
