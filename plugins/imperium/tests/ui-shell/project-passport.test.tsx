// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BindingDetails } from "../../src/ui/projects/binding-details.tsx";
import { projectsT } from "../../src/ui/projects/server-badge.tsx";
import type { ProjectPassportPort } from "../../src/ui/ports.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

const passport = {
  check: { command: "make check", source: "Makefile: check", by: "code" as const },
  run: { command: "make run", ready: "Готово", stop: "make stop", by: "agent" as const },
  checkOff: false,
};

function mountPassport(passport: ProjectPassportPort) {
  const port = { list: async () => ({ projects: [], nodes: [] }), candidates: async () => [],
    bind: async () => ({ ok: true as const }), baseCommits: async () => new Map<string, string>(), passport };
  return mount(<BindingDetails t={projectsT} port={port} projectId="p1" store={createUiStore()} tabIndex={0} local
    binding={{ bindingId: "b1", bbProjectId: "bb1", nodeId: "n1", rev: 1, state: "active", refState: "ok", repository: null }}/>);
}

const saveButton = (host: ParentNode) => Array.from(host.querySelectorAll("button")).find(x => x.textContent === "Сохранить");

it("в сведениях показывает паспорт и сохраняет команду с выключателем", async () => {
  const read = vi.fn(async () => ({ passport, editable: true }));
  const save = vi.fn(async () => {});
  const { host } = mountPassport({ read, save });
  await until(() => expect(host.textContent).toContain("Makefile: check"));
  expect(read).toHaveBeenCalledExactlyOnceWith("p1");
  expect(host.textContent).toContain("make run");
  expect(host.textContent).toContain("Готово");
  expect(host.textContent).toContain("make stop");
  const input = host.querySelector<HTMLInputElement>('input[name="passport-check"]')!;
  expect(input.value).toBe("make check");
  expect(input.closest("dd")?.querySelector("small")?.textContent).toBe("Откуда взята команда: Makefile: check");
  expect(input.labels?.[0]?.textContent).toBe("Команда проверки");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "make verify");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const toggle = host.querySelector<HTMLInputElement>('input[name="passport-off"]')!;
  expect(toggle.checked).toBe(false);
  await click(toggle);
  await click(saveButton(host));
  expect(save).toHaveBeenCalledExactlyOnceWith("p1", { check: "make verify", checkOff: true });
});

it("без команды запуска нет строк запуска, готовности и остановки", async () => {
  const { host } = mountPassport({ read: async () => ({ passport: { ...passport, run: null }, editable: true }), save: vi.fn() });
  await until(() => expect(host.querySelector('[name="passport-check"]')).not.toBeNull());
  const details = host.querySelector('[aria-label="Паспорт проекта"]')!;
  expect(Array.from(details.querySelectorAll("dt"), cell => cell.textContent)).toEqual(["Команда проверки"]);
});

it("без права правки показывает паспорт и состояние команды без редактора", async () => {
  const save = vi.fn(async () => {});
  const { host } = mountPassport({ read: async () => ({ passport: { ...passport, checkOff: true }, editable: false }), save });
  await until(() => expect(host.textContent).toContain("Проверка проекта выключена"));
  expect(host.textContent).toContain("make check");
  expect(host.querySelector("input")).toBeNull();
  expect(saveButton(host)).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

it("выключатель сохраняет только флаг, отказ оставляет выбор для повтора", async () => {
  const save = vi.fn(async () => { throw new Error("отказ"); });
  const { host } = mountPassport({ read: async () => ({ passport, editable: true }), save });
  await until(() => expect(host.querySelector('[name="passport-off"]')).not.toBeNull());
  const toggle = host.querySelector<HTMLInputElement>('[name="passport-off"]')!;
  await click(toggle);
  await click(saveButton(host));
  await until(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe("Не удалось сохранить паспорт."));
  expect(toggle.checked).toBe(true);
  expect(save).toHaveBeenCalledExactlyOnceWith("p1", { checkOff: true });
});
