// @vitest-environment jsdom
import { act, useState } from "react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { IntroduceDialog } from "../../src/ui/projects/introduce-dialog.tsx";
import type { ProjectsPort, ProjectsSnapshot } from "../../src/ui/ports.ts";
import { createOwnerDesk } from "../../src/ui/owner/desk.ts";
import { createCommandSender } from "../../src/ui/owner/command-sender.ts";
import { createBoardShared } from "../../src/ui/rpc/board-port.ts";
import { sendCommand, type PanelRpc } from "../../src/ui/rpc/panel-rpc.ts";
import { projectsPort } from "../../src/ui/rpc/projects-port.ts";
import { developmentPipeline } from "../../src/core/orchestration/pipeline/builtin-development.ts";
import { saveVersion } from "../../src/core/orchestration/pipeline/store.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { meta, owned, sql, unloadAll } from "../support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { bbOfSource, OWN_HOST } from "../support/p3c-repo-facts.ts";
import { anchored, facts, fakeSource, HEAD } from "../support/projects-kit.ts";
import { click, conflict, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { unmountAll(); vi.unstubAllGlobals(); await unloadAll(); });
afterAll(disposeStorageHosts);

const data: ProjectsSnapshot = {
  nodes: [{ nodeId: "node-7", local: true, name: null, admission: "admitted", linkState: "up", confirmedAt: null }],
  projects: [{ projectId: "p1", name: "Сайт", rev: 3, bindings: [] }],
};

const buttonNamed = (root: ParentNode, label: string) => Array.from(root.querySelectorAll("button")).find((button) => button.textContent === label)!;

async function world(over: Partial<ProjectsPort> = {}) {
  const introduce = vi.fn(async () => ({ ok: true as const }));
  const port: ProjectsPort = {
    list: async () => data,
    candidates: async () => [{ nodeId: "node-7", bbProjectId: "bb-oko", name: "oko" }],
    bind: async () => ({ ok: true }),
    introduce,
    inventory: async () => ({ ok: true, dirty: true, files: 1, lines: 12, tokens: null }),
    ...over,
  };
  function Surface() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>Открыть</button>
      {open && <IntroduceDialog port={port} onClose={() => setOpen(false)} onAnswer={() => undefined} />}
    </>;
  }
  const { host } = mount(<Surface />);
  const trigger = buttonNamed(host, "Открыть");
  act(() => trigger.focus());
  await click(trigger);
  return { host, trigger, introduce };
}

it.each([390, 1280])("галочки, оценка и клавиатура при ширине %s", async (width) => {
  vi.stubGlobal("innerWidth", width);
  const { host, trigger, introduce } = await world();
  await until(() => expect(host.textContent).toContain("Незакоммиченные изменения в знакомство не попадут"));
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.activeElement).toBe(dialog.querySelector('select[name="bbProject"]'));
  expect(dialog.textContent).toContain("Объём чтения оценить не удалось");
  const map = dialog.querySelector<HTMLInputElement>('input[name="map"]')!;
  const review = dialog.querySelector<HTMLInputElement>('input[name="review"]')!;
  const scheme = dialog.querySelector<HTMLInputElement>('input[name="scheme"]')!;
  expect([scheme.checked, scheme.disabled]).toEqual([false, false]);
  expect([map.checked, review.checked]).toEqual([true, true]);
  await click(map);
  expect([map.checked, review.checked, scheme.checked, scheme.disabled]).toEqual([false, true, false, true]);
  await click(review);
  expect([map.checked, review.checked]).toEqual([false, false]);
  const details = dialog.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("Дополнительно");
  expect(details.querySelector('input[name="newName"]')).not.toBeNull();
  expect(details.querySelector('select[name="target"]')?.textContent).toContain("Сайт");
  const add = buttonNamed(dialog, "Добавить");
  expect(add.disabled).toBe(false);
  await click(add);
  await until(() => expect(introduce).toHaveBeenCalledWith({
    binding: { nodeId: "node-7", bbProjectId: "bb-oko", newProjectName: "oko", expectedRev: 0 },
    wishes: [], map: false, review: false,
  }));
  await until(() => expect(document.activeElement).toBe(trigger));
});

it("Tab охватывает поле пожеланий и три галочки, Esc возвращает фокус", async () => {
  const { host, trigger } = await world();
  await until(() => expect(host.querySelector('select[name="bbProject"]')).toBe(document.activeElement));
  const key = (key: string) => act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  key("Tab");
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
  key("Tab");
  expect(document.activeElement?.getAttribute("name")).toBe("map");
  key("Tab");
  expect(document.activeElement?.getAttribute("name")).toBe("review");
  key("Tab");
  expect(document.activeElement?.getAttribute("name")).toBe("scheme");
  key("Escape");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});


function textIn(field: HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const detached = (rev: number, projectId = "p1") => ({
  nodeId: "node-7", bbProjectId: "bb-oko", name: "oko", previous: { bindingId: "b-oko", projectId, rev },
});

it("после конфликта снятой пары получает ревизию 6, сохраняя пожелания и галочки", async () => {
  const candidates = vi.fn().mockResolvedValueOnce([detached(4)]).mockResolvedValue([detached(6)]);
  const introduce = vi.fn()
    .mockResolvedValueOnce({ ok: false, error: conflict().error })
    .mockImplementation(async (input) => ({ ok: input.binding.expectedRev === 6, error: conflict().error }));
  const { host } = await world({ candidates, introduce });
  await until(() => expect(host.querySelector('select[name="bbProject"]')).not.toBeNull());
  textIn(host.querySelector("textarea")!, "Не потерять текст");
  await click(host.querySelector<HTMLInputElement>('input[name="map"]'));
  await click(buttonNamed(host, "Добавить"));
  await until(() => expect(candidates).toHaveBeenCalledTimes(2));
  await click(buttonNamed(host, "Добавить"));
  expect(introduce.mock.calls).toEqual([
    [{ binding: { nodeId: "node-7", bbProjectId: "bb-oko", projectId: "p1", expectedRev: 4 }, wishes: ["Не потерять текст"], map: false, review: true }],
    [{ binding: { nodeId: "node-7", bbProjectId: "bb-oko", projectId: "p1", expectedRev: 6 }, wishes: ["Не потерять текст"], map: false, review: true }],
  ]);
  expect(host.querySelector("dialog")).toBeNull();
});

it("снятая пара с отсутствующей целью показывает недоступный проект", async () => {
  const { host } = await world({ candidates: async () => [detached(6, "p-gone")] });
  await until(() => expect(host.querySelector('select[name="bbProject"]')).not.toBeNull());
  const target = host.querySelector<HTMLSelectElement>('select[name="target"]')!;
  expect(target.selectedOptions[0]?.textContent).toBe("Проект недоступен");
  expect(target.value).toBe("p-gone");
  expect(target.disabled).toBe(true);
});

it.each([
  [Array.from({ length: 51 }, () => "Строка").join("\n"), "Не больше 50 строк"],
  ["я".repeat(16001), "Строка 1: не больше 16\u00a0000 знаков"],
])("ограничение показано возле пожеланий до отправки", async (text, message) => {
  const { host, introduce } = await world();
  await until(() => expect(host.querySelector('select[name="bbProject"]')).not.toBeNull());
  const field = host.querySelector("textarea")!;
  textIn(field, text);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe(message);
  const add = buttonNamed(host, "Добавить");
  expect(add.disabled).toBe(true);
  await click(add);
  expect(introduce).not.toHaveBeenCalled();
});


async function realRetry(change?: "destination" | "candidate") {
  let showOko = true;
  const repo = bbOfSource(fakeSource((request) => request.anchorCommit === undefined
    ? facts({ bbProjectId: request.bbProjectId })
    : anchored({ headCommit: HEAD, bbProjectId: request.bbProjectId })), "test-node");
  repo.sdk.projects.list = async () => [
    ["bb-oko", "oko"], ["bb-anchor1", "anchor 1"], ["bb-anchor2", "anchor 2"], ["bb-spare", "spare"], ["bb-reserve", "reserve"],
  ].filter(([id]) => showOko || id !== "bb-oko").map(([id, name]) => ({ id, name, sources: [{ id: `src-${id}`, type: "local_path", hostId: OWN_HOST, path: `/srv/${id}` }] })) as never;
  const t = await owned({}, { repo });
  const reader = sql(t.h);
  const uow = createUnitOfWork(reader, () => null);
  const seed = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
  const saved = uow.run((tx) => saveVersion(tx, { ...seed, id: "test-development", base_version: 0 }, { actor: "seed", now: 1 }));
  expect(saved).toMatchObject({ ok: true, value: { ok: true } });
  const node_id = meta(t.h, "node_id");
  const bind = async (bb_project_id: string, name: string | null, project?: string) => {
    const result = await t.signed("project.bind", project === undefined
      ? { scope: {}, expected_rev: 0, payload: { bb_project_id, node_id, new_project_name: name } }
      : { scope: { project }, expected_rev: 1, payload: { bb_project_id, node_id, project_id: project } });
    expect(result.status).toBe("ok");
    return { project: result.entity_refs[0].id as string, binding: result.entity_refs[1].id as string };
  };
  const p1 = (await bind("bb-anchor1", "P1")).project;
  const p2 = (await bind("bb-anchor2", "P2")).project;
  const attempts: { scope: unknown; expected_rev: unknown; status: unknown }[] = [];
  const rpc: PanelRpc = {
    async call(method, input) {
      const result = await t.h.callRpc(method, input);
      if (method === "project.introduce") {
        const { scope, expected_rev } = input as { scope: unknown; expected_rev: unknown };
        attempts.push({ scope, expected_rev, status: result.status });
        if (attempts.length === 1 && change === "destination") {
          const moved = await bind("bb-oko", null, p2);
          expect(await t.signed("project.unbind", {
            scope: { project: p2 }, expected_rev: 1, payload: { binding_id: moved.binding },
          })).toMatchObject({ status: "ok" });
        }
        if (attempts.length === 1 && change === "candidate") showOko = false;
      }
      return result;
    },
  };
  const shared = createBoardShared();
  const sender = createCommandSender(createOwnerDesk(), (command, proof) => sendCommand(rpc, command, proof));
  const port = projectsPort(rpc, sender, shared, shared.stale);
  const { host } = await world(port);
  await until(() => expect(host.querySelector<HTMLSelectElement>('select[name="bbProject"]')?.value).toBe("bb-oko"));
  const details = host.querySelector("details")!;
  details.open = true;
  const select = details.querySelector<HTMLSelectElement>('select[name="target"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, p1);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  details.open = false;
  textIn(host.querySelector("textarea")!, "Задача для выбранного проекта");
  await click(host.querySelector<HTMLInputElement>('input[name="map"]'));
  await click(host.querySelector<HTMLInputElement>('input[name="review"]'));
  await bind("bb-spare", null, p1);
  await click(buttonNamed(host, "Добавить"));
  await until(() => {
    expect(attempts).toEqual([{ scope: { project: p1 }, expected_rev: 1, status: "conflict" }]);
    expect(host.querySelector<HTMLInputElement>('input[name="map"]')?.disabled).toBe(false);
    expect(host.querySelector<HTMLSelectElement>('select[name="bbProject"]')?.disabled).toBe(false);
  });
  return { host, details, select, p1, p2, attempts, wishes: () => reader.all("SELECT project_id, goal FROM campaign WHERE id <> 'c1'") };
}

it("после конфликта пожелание из P1 не уходит в новую снятую привязку P2 без явного выбора", async () => {
  const t = await realRetry("destination");
  await click(buttonNamed(t.host, "Добавить"));
  expect(t.wishes()).toEqual([]);
  expect(t.attempts).toEqual([{ scope: { project: t.p1 }, expected_rev: 1, status: "conflict" }]);
  expect(t.details.open).toBe(true);
  expect(t.host.textContent).toContain("Цель изменилась: было oko → P1, стало oko → P2");
  expect(t.select.value).toBe(t.p2);
  expect(t.host.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Задача для выбранного проекта");
  expect(Array.from(t.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'), ({ checked }) => checked)).toEqual([false, false, false]);
  await click(buttonNamed(t.host, "Выбрать эту цель"));
  await click(buttonNamed(t.host, "Добавить"));
  expect(t.wishes()).toEqual([{ project_id: t.p2, goal: "Задача для выбранного проекта" }]);
  expect(t.attempts.at(-1)).toEqual({ scope: { project: t.p2 }, expected_rev: 2, status: "ok" });
});

it("настоящий конфликт ревизии для прежней цели повторяется без нового выбора", async () => {
  const t = await realRetry();
  expect(t.details.open).toBe(false);
  expect(t.host.textContent).not.toContain("Цель изменилась");
  expect(buttonNamed(t.host, "Добавить").disabled).toBe(false);
  await click(buttonNamed(t.host, "Добавить"));
  expect(t.attempts).toEqual([
    { scope: { project: t.p1 }, expected_rev: 1, status: "conflict" },
    { scope: { project: t.p1 }, expected_rev: 2, status: "ok" },
  ]);
  expect(t.wishes()).toEqual([{ project_id: t.p1, goal: "Задача для выбранного проекта" }]);
});


it("исчезнувший проект BB не заменяется другим до явного выбора", async () => {
  const t = await realRetry("candidate");
  expect(t.details.open).toBe(true);
  expect(t.host.textContent).toContain("Цель изменилась: было oko → P1, стало Проект недоступен");
  const picker = t.host.querySelector<HTMLSelectElement>('select[name="bbProject"]')!;
  expect(picker.value).toBe("bb-oko");
  await click(buttonNamed(t.host, "Добавить"));
  expect(t.wishes()).toEqual([]);
  expect(t.attempts).toHaveLength(1);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(picker, "bb-reserve");
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(t.host.textContent).toContain("Цель: reserve → P1");
  await click(buttonNamed(t.host, "Добавить"));
  expect(t.attempts.at(-1)).toEqual({ scope: { project: t.p1 }, expected_rev: 2, status: "ok" });
  expect(t.wishes()).toEqual([{ project_id: t.p1, goal: "Задача для выбранного проекта" }]);
});

it("выбор сразу после чтения описи не закрепляет предыдущий проект", async () => {
  const { host, introduce } = await world({
    candidates: async () => [{ nodeId: "node-7", bbProjectId: "a", name: "Альфа" }, { nodeId: "node-7", bbProjectId: "b", name: "Бета" }],
    inventory: async (id) => {
      if (id === "a") {
        const input = document.querySelector<HTMLSelectElement>('select[name="bbProject"]')!;
        input.value = "b";
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return { ok: true, dirty: false, files: 1, lines: 12, tokens: null };
    },
  });
  const selected = host.querySelector<HTMLSelectElement>('select[name="bbProject"]')!;
  expect(selected.value).toBe("b");
  expect(host.textContent).not.toContain("Цель изменилась");
  await click(buttonNamed(host, "Добавить"));
  expect(introduce).toHaveBeenCalledExactlyOnceWith({
    binding: { nodeId: "node-7", bbProjectId: "b", newProjectName: "Бета", expectedRev: 0 },
    wishes: [], map: true, review: true,
  });
});
