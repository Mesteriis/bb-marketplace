// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ProjectsPane } from "../../src/ui/projects/projects-pane.tsx";
import { BindingDetails } from "../../src/ui/projects/binding-details.tsx";
import { projectsT } from "../../src/ui/projects/server-badge.tsx";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

it("предложение с двумя примерами и полной командой видно над правилами рядом с паспортом", async () => {
  const command = "make check CONNECTION_CHECK=all TARGET=workspace";
  const rule = { id: "active", text: "Снимай временные файлы", rev: 1 };
  const offer = { id: "draft", text: "Закрывай файлы", command, hash: "shown", examples: [
    { runId: "a", no: 1, place: "src/first.ts:7", problem: "Не закрывает файл", need: "Проверить ошибку" },
    { runId: "b", no: 2, place: "src/second.ts:4", problem: "Теряет дескриптор", need: "Закрывать файл" },
  ] as const };
  const projectRules = { offers: [offer], rules: [rule] };
  let visible = projectRules;
  const save = vi.fn(async () => { visible = { offers: [], rules: [rule, { id: "draft", text: "Закрывай файлы", rev: 1 }] }; });
  const port = { list: async () => ({ projects: [], nodes: [] }), candidates: async () => [],
    bind: async () => ({ ok: true as const }), baseCommits: async () => new Map<string, string>(),
    passport: { read: async () => ({ passport: { check: null, run: null, checkOff: false }, editable: true }), save: vi.fn() },
    rules: { read: async () => ({ ...visible, editable: true }), save },
  };
  const { host } = mount(<BindingDetails t={projectsT} port={port} projectId="p1" store={createUiStore()} tabIndex={0} local
    binding={{ bindingId: "b1", bbProjectId: "bb1", nodeId: "n1", rev: 1, state: "active", refState: "ok", repository: null }}/>);
  await until(() => expect(host.querySelector('[aria-label="Правила проекта"]')).not.toBeNull());
  const panel = host.querySelector('[aria-label="Правила проекта"]')!;
  expect(panel.previousElementSibling?.getAttribute("aria-label")).toBe("Паспорт проекта");
  expect(Array.from(panel.querySelectorAll("code"), node => node.textContent)).toEqual([command, "src/first.ts:7", "src/second.ts:4"]);
  expect(panel.textContent?.indexOf("Закрывай файлы")).toBeLessThan(panel.textContent!.indexOf("Снимай временные файлы"));
  const accept = Array.from(panel.querySelectorAll("button")).find(node => node.textContent === "Принять");
  expect(accept?.tabIndex).toBe(0);
  await click(accept);
  await until(() => expect(panel.querySelector('[data-part="rule-offer"]')).toBeNull());
  expect(save).toHaveBeenCalledExactlyOnceWith("p1", { action: "accept", id: "draft", hash: "shown" });
  expect(panel.textContent).toContain("Закрывай файлы");
});

it("открывает сведения выбранной в приёмке привязки с доступом с клавиатуры", async () => {
  const read = vi.fn(async () => ({ editable: true, rules: [], offers: [] }));
  const port = {
    list: async () => ({ projects: [{
      projectId: "p1", name: "Стенд", rev: 1,
      bindings: [{ bindingId: "b1", bbProjectId: "bb1", nodeId: "n1", rev: 1, state: "active" as const, refState: "ok" as const, repository: null }],
    }], nodes: [{ nodeId: "n1", name: "Стенд", local: true, admission: "admitted" as const, linkState: "up" as const, confirmedAt: new Date(1) }] }),
    candidates: async () => [], bind: async () => ({ ok: true as const }), baseCommits: async () => new Map<string, string>(),
    rules: { read, save: vi.fn() },
  };
  const { host } = mount(<ProjectsPane port={port} sidebar store={createUiStore()} detailsBinding="b1"/>);
  await until(() => expect(host.querySelector('[aria-label="Правила проекта"]')).not.toBeNull());
  expect(read).toHaveBeenCalledExactlyOnceWith("p1");
  expect(host.querySelector<HTMLButtonElement>('[data-focus="details:b1"]')?.tabIndex).toBe(0);
});
