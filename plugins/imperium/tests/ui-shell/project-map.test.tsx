// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectMapView } from "../../src/core/domain/introduction-map.ts";
import { ProjectMap, ProjectMapTabs } from "../../src/ui/projects/project-map.tsx";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const saved: NonNullable<ProjectMapView["saved"]> = {
  commit: "1111111111111111111111111111111111111111", createdAt: 1_767_225_600_000, fingerprint: "stamp",
  stale: ["part-1"], incomplete: true,
  map: {
    overview: "Склад документов",
    parts: Array.from({ length: 40 }, (_, index) => ({
      key: `part-${index + 1}`, title: `Часть ${index + 1}`, purpose: "Работа с документами",
      paths: [`src/${index + 1}.ts`], mainFiles: [`src/${index + 1}.ts`],
      dependsOn: index === 1 ? ["part-1"] : [], tests: [],
    })),
    howTo: { build: null, run: "npm start", check: null, install: null }, external: ["Почта"],
    unread: [{ path: "bin", reason: "Двоичный файл" }],
  },
};
const label = (root: ParentNode, name: string) => Array.from(root.querySelectorAll("button")).find(button => button.textContent === name)!;

it.each([390, 1280])("рисует разделы по порядку и все 40 частей при ширине %d", async width => {
  const read = vi.fn(async () => ({ bindingId: "b", checked: true, saved }));
  const { host: root } = mount(<div style={{ width }}><ProjectMap projectId="p" port={{ map: read }}/></div>);
  await until(() => expect(root.querySelectorAll(".project-map-part")).toHaveLength(40));
  expect(Array.from(root.querySelectorAll("h3")).map(node => node.textContent))
    .toEqual(["Обзор", "Схема частей", "Части", "Работа с проектом", "Внешние системы", "Непрочитанное"]);
  expect(root.textContent).toContain("Часть 1 · устарела");
  expect(root.textContent).toContain("Карта неполна");
  expect(root.textContent).toContain("не запускалось");
  expect(root.textContent).toContain("От неё зависятЧасть 2");
  expect(root.textContent).toContain("111111111");
  expect(read).toHaveBeenCalledExactlyOnceWith("p");
});

it("перечитывание запускает только карту, а удаление требует отдельного подтверждения", async () => {
  const read = vi.fn(async (): Promise<ProjectMapView> => ({ bindingId: "b", checked: true, saved }));
  const introduce = vi.fn(async () => ({ ok: true as const }));
  const removeMap = vi.fn(async () => undefined);
  const { host: root } = mount(<ProjectMap projectId="p" port={{ map: read, introduce, removeMap }}/>);
  await until(() => expect(label(root, "Прочитать заново")).toBeDefined());
  await click(label(root, "Прочитать заново"));
  expect(introduce).toHaveBeenCalledExactlyOnceWith({ projectId: "p", bindingId: "b", wishes: [], map: true, review: false });
  expect(root.textContent).toContain("Склад документов");
  await click(label(root, "Удалить карту"));
  expect(removeMap).not.toHaveBeenCalled();
  read.mockResolvedValue({ bindingId: "b", checked: false, saved: null });
  await click(label(root, "Подтвердить удаление"));
  await until(() => expect(root.textContent).toContain("Карта ещё не составлена"));
  expect(removeMap).toHaveBeenCalledExactlyOnceWith("p", "stamp");
});


it("сверяет карту при открытии вкладки, а просмотр доски Git не читает", async () => {
  const read = vi.fn(async () => ({ bindingId: null, checked: false, saved: null }));
  const { host: root } = mount(<ProjectMapTabs projectId="p" port={{ map: read }}><p>Доска проекта</p></ProjectMapTabs>);
  expect(root.textContent).toContain("Доска проекта");
  expect(read).not.toHaveBeenCalled();
  await click(label(root, "Карта"));
  await until(() => expect(root.textContent).toContain("Карта ещё не составлена"));
  expect(read).toHaveBeenCalledExactlyOnceWith("p");
  await click(label(root, "Доска"));
  expect(root.textContent).toContain("Доска проекта");
  await click(label(root, "Карта"));
  await until(() => expect(root.textContent).toContain("Карта ещё не составлена"));
  expect(read.mock.calls).toEqual([["p"], ["p"]]);
});


it("завершение знакомства обновляет открытую карту, а отказ удаления остаётся после перечитывания", async () => {
  const read = vi.fn(async (): Promise<ProjectMapView> => ({ bindingId: "b", checked: true, saved }));
  const introduce = vi.fn(async () => ({ ok: true as const, introductionRunId: "run-map" }));
  const removeMap = vi.fn(async () => { throw new Error("rev_conflict"); });
  let notify: (() => void) | undefined;
  const activity = {
    subscribe(callback: () => void) { notify = callback; return () => { notify = undefined; }; },
    run: vi.fn(async () => ({ run: { state: "running" } })),
  };
  const { host: root } = mount(<ProjectMap projectId="p" port={{ map: read, introduce, removeMap }} activity={activity}/>);
  await until(() => expect(label(root, "Прочитать заново")).toBeDefined());
  await click(label(root, "Прочитать заново"));
  expect(label(root, "Прочитать заново").disabled).toBe(true);
  read.mockResolvedValue({ bindingId: "b", checked: true, saved: { ...saved, fingerprint: "stamp-new",
    map: { ...saved.map, overview: "Обновлённый склад" } } });
  activity.run.mockResolvedValue({ run: { state: "done" } });
  await act(async () => notify?.());
  await until(() => expect(root.textContent).toContain("Обновлённый склад"));
  expect(label(root, "Прочитать заново").disabled).toBe(false);
  await click(label(root, "Удалить карту"));
  await click(label(root, "Подтвердить удаление"));
  await until(() => expect(read).toHaveBeenCalledTimes(3));
  expect(root.querySelector('[role="alert"]')?.textContent).toBe("Не удалось удалить карту.");
});

it("сводка выше обзора, а пути непрочитанного свёрнуты и ограничены 200 на причину", async () => {
  const unread = Array.from({ length: 203 }, (_, i) => ({ path: `файл-${i}`, reason: "Недоступен" }));
  const read = async () => ({ bindingId: "b", checked: false, saved: { ...saved, map: { ...saved.map, unread } } });
  const { host: root } = mount(<ProjectMap projectId="p" port={{ map: read }}/>);
  await until(() => expect(root.textContent).toContain("Склад документов"));
  expect(root.textContent!.indexOf("111111111"))
    .toBeLessThan(root.textContent!.indexOf("Склад документов"));
  const group = Array.from(root.querySelectorAll("details")).find(item => item.querySelector("summary")?.textContent === "Недоступен · 203");
  expect(group?.open).toBe(false);
  expect(group?.querySelectorAll("li")).toHaveLength(200);
  expect(group?.textContent).toContain("ещё 3");
});
