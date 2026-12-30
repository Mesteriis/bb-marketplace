// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Workspace } from "../../src/ui/pipeline/workspace.tsx";
import type { PipelinePort } from "../../src/ui/pipeline/port.ts";

it.each(["Доска", "Гант", "Замечание", "Возврат", "Заявка"])("перенос панели BB туда и обратно: %s", async mode => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const run = { runId: "r", rev: 5, title: "Список дел", state: "running", now: { kind: "working" }, stageKey: "dev" };
  const card = { cardId: "c", no: 1, title: "Фильтры", state: "waiting_owner", rev: 4, round: 1, after: [], blocks: [],
    returns: {used:0,limit:2}, steps: [], holder: { kind: "author", threadRef: {threadId:"thread"} },
    waiting: { reason: "silent", since: 20, actions: ["repeat", "open_thread"], cardId: "c" } };
  const send = vi.fn();
  const port = {
    subscribe: () => () => {}, changes: async () => ({seq:1}), runs: async () => [run], send,
    pipelines: async () => ({pipelines:[]}),
    run: async () => ({run, cards:[card], stages:[{ key:"dev", title:"Исполнение", state:"current" }], now:100}),
  } as unknown as PipelinePort;
  const open = vi.fn();
  const mount = (key: number) => act(async () => root.render(
    <Workspace key={key} project={null} port={port} useThread={() => ({waits:true, open})} />
  ));
  const click = (name: string) => act(async () => {
    const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(name));
    expect(button, name).toBeDefined();
    button!.click();
  });
  const input = () => host.querySelector<HTMLTextAreaElement>(mode === "Замечание" ? ".ip-question textarea" : "dialog textarea");
  const area = () => host.querySelector<HTMLElement>(mode === "Гант" ? ".ig" : ".ip-scroll")!;
  try {
    await mount(1);
    await click("Список дел");
    await click("Открыть тред");
    expect(open).toHaveBeenCalledOnce();
    if (mode === "Гант") await click("Гант");
    if (mode === "Замечание") expect(host.textContent).toContain("Вопрос и ответ");
    if (mode === "Возврат") await click("Вернуть на стадию");
    if (mode === "Заявка") {
      await click("Все заявки");
      await click("Создать заявку");
    }
    const draft = ["Замечание","Возврат","Заявка"].includes(mode);
    if (draft) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input(),"Проверить фильтры");
        input()!.dispatchEvent(new Event("input",{bubbles:true}));
      });
    } else {
      area().scrollTop = 73;
      area().scrollLeft = 34;
      area().dispatchEvent(new Event("scroll"));
    }
    for (const key of [2,3]) {
      await mount(key);
      if (draft) expect(input()?.value).toBe("Проверить фильтры");
      else {
        expect(area()?.scrollTop).toBe(73);
        expect(area()?.scrollLeft).toBe(34);
      }
    }
    expect(send).not.toHaveBeenCalled();
    if (!draft) {
      await click("Все заявки");
      await mount(4);
      expect(host.querySelector(".ip-table")).not.toBeNull();
    }
  } finally { await act(async () => root.unmount()); host.remove(); }
});
