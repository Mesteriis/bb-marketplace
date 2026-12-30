// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FirstProject } from "../../src/ui/pipeline/header-slot.tsx";
import type { PipelinePort } from "../../src/ui/pipeline/port.ts";
import { Workspace } from "../../src/ui/pipeline/workspace.tsx";
import type { ProjectsPort } from "../../src/ui/ports.ts";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
const fill = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

it.each([{ label: "Бэклог", start: false }, { label: "Отдать в работу", start: true }])("пустая доска открывает «Новый проект» и отправляет в $label", async ({ label, start }) => {
  const send = vi.fn(async () => ({ ok: false, code: "ideas_path_taken", params: { path: "/tmp/Идеи" } }));
  const port = {
    runs: async () => ({ runs: [] }),
    cards: async () => ({ ideas: [], cards: [], questions: [], doneTotal: 0 }),
    pipelines: async () => ({ pipelines: [{ pipelineId: "copy", state: "active", name: "Проба", version: 1 }] }),
    subscribe: () => () => {},
    changes: async () => ({ seq: 1, runs: [], pipelines: false, list: false }),
    send,
  } as unknown as PipelinePort;
  const projects = {
    list: async () => ({ nodes: [], projects: [] }), candidates: async () => [], bind: async () => ({ ok: true }),
    ideas: async () => ({ path: "/tmp/Идеи", pipelineIds: ["copy"] }),
  } as ProjectsPort;

  mount(<FirstProject.Provider value={{ bind: vi.fn() }}><Workspace port={port} projects={projects} project={null} /></FirstProject.Provider>);
  await until(() => expect(button("Новый проект")).toBeDefined());
  expect(button("Новый проект")?.parentElement).toBe(button("Связать проект")?.parentElement);
  await click(button("Новый проект"));
  await until(() => expect(document.querySelector("dialog")?.textContent).toContain("/tmp/Идеи"));
  fill(document.querySelector("dialog input")!, "  Мой проект  ");
  fill(document.querySelector("dialog textarea")!, "  Сделать прототип  ");
  await click(button(label));
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: "pipeline.run.create", scope: {},
    payload: { pipeline_id: "copy", title: "Мой проект", text: "Сделать прототип", start },
  });
});
