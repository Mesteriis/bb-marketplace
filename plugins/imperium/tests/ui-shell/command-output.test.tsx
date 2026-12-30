// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { CommandOutput } from "../../src/ui/pipeline/command-output.tsx";
import { mount, unmountAll } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

it("при коде 0 с упавшими видны предупреждение, счётчики и ошибки", () => {
  const digest = { tool: "vitest", unit: "tests" as const, passed: 8331, failed: 2, skipped: 0, warnings: null, hidden: 0, lines: 20,
    failures: [{ name: "Ответ API", text: "Ожидался 200" }], more: ["Загрузка"] };
  const check = { criterionId: "k1", command: "npm test", exitCode: 0, timedOut: false, tail: "Старый вывод", durationMs: 42, digest };
  const { host } = mount(<CommandOutput check={check} selected />);
  expect(host.querySelector("summary")?.textContent).toContain("прошло 8331, не прошло 2");
  expect(host.querySelector("[data-warning=true]")?.getAttribute("aria-label")).toBe("Код выхода 0, но в выводе есть упавшие");
  expect(host.querySelector('path[d="M6 10l3 3 5-6"]')).toBeNull();
  expect(Array.from(host.querySelectorAll("li"), item => item.textContent)).toEqual(["Ответ APIОжидался 200", "Загрузка"]);
  const tail = host.querySelector("details details") as HTMLDetailsElement;
  expect(tail.querySelector("summary")?.textContent).toBe("Хвост вывода");
  expect(tail.open).toBe(false);
  expect(tail.querySelector("pre")?.textContent).toBe("Старый вывод");
});

it("у старой проверки хвост сразу виден при открытии", () => {
  const { host } = mount(<CommandOutput selected check={{ criterionId: "k1", command: "npm test", exitCode: 1, timedOut: false, tail: "Прежняя ошибка", durationMs: 20 }} />);
  expect(host.querySelector("details details")).toBeNull();
  expect(host.querySelector("pre")?.textContent).toBe("Прежняя ошибка");
});

it("код 0 без ошибок в сводке отмечен галочкой", () => {
  const digest = { tool: "vitest", unit: "tests" as const, passed: 8, failed: 0, skipped: 0, warnings: 0, hidden: 0, lines: 4, failures: [], more: [] };
  const { host } = mount(<CommandOutput check={{ command: "npm test", exitCode: 0, timedOut: false, tail: "", durationMs: 42, digest }}/>);
  expect(host.querySelector("[data-passed=true]")?.getAttribute("aria-label")).toBe("Код выхода 0");
  expect(host.querySelector('path[d="M6 10l3 3 5-6"]')).not.toBeNull();
});
