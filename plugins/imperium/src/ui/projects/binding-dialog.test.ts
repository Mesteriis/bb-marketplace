// P4-03, диалог привязки: что уходит в bind (проверки 7, 10, 12) и как различаются одноимённые проекты.
import { describe, expect, it } from "vitest";
import { UI_PROJECTS_KEYS } from "../../core/i18n/keys/ui-projects.ts";
import { UI_PROJECTS_RU } from "../i18n/ru/ui-projects.ts";
import type { BbProjectCandidate, ProjectRow } from "../ports.ts";
import { bindInputOf, projectLabels } from "./binding-dialog.tsx";

const project = (projectId: string, name: string, rev: number, bindings: ProjectRow["bindings"] = []): ProjectRow => ({ projectId, name, rev, bindings });
const PROJECTS = [project("p1", "web", 3), project("p2", "api", 7)];
const FREE: BbProjectCandidate = { nodeId: "n1", bbProjectId: "bb-new", name: "web-clone" };
const DETACHED: BbProjectCandidate = { nodeId: "n1", bbProjectId: "bb-old", name: "old", previous: { bindingId: "b9", projectId: "p2", rev: 4 } };

describe("тело bind: только идентификаторы и версия", () => {
  it("новый проект — имя без краевых пробелов и expectedRev 0", () => {
    expect(bindInputOf({ target: "", newName: "  сайт  " }, FREE, PROJECTS))
      .toStrictEqual({ newProjectName: "сайт", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 0 });
  });
  it("существующий проект — его rev из снимка", () => {
    expect(bindInputOf({ target: "p1", newName: "" }, FREE, PROJECTS))
      .toStrictEqual({ projectId: "p1", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 3 });
  });
  it("снятая ранее пара — только к прежнему проекту и с rev прежней привязки", () => {
    expect(bindInputOf({ target: "p1", newName: "сайт" }, DETACHED, PROJECTS))
      .toStrictEqual({ projectId: "p2", nodeId: "n1", bbProjectId: "bb-old", expectedRev: 4 });
  });
  it.each([
    ["нет проекта BB", { target: "p1", newName: "" }, undefined],
    ["новый без названия", { target: "", newName: "   " }, FREE],
    ["проект пропал из снимка", { target: "p404", newName: "" }, FREE],
  ])("%s → отправлять нечего", (_case, choice, candidate) => {
    expect(bindInputOf(choice, candidate, PROJECTS)).toBeNull();
  });
});

describe("подписи проектов в выборе", () => {
  const binding = (nodeId: string, bbProjectId: string, repository: string | null) =>
    ({ bindingId: `b-${bbProjectId}`, rev: 1, nodeId, bbProjectId, state: "active" as const, refState: "ok" as const, repository });
  const nodeName = (nodeId: string) => ({ n1: "Локальный узел", n2: "сервер-2" })[nodeId] ?? nodeId;
  it("единственное имя остаётся как есть", () => {
    expect(projectLabels(PROJECTS, nodeName)).toEqual(["web", "api"]);
  });
  it("одинаковые имена различаются узлом, адресом и проектом BB", () => {
    const same = [
      project("p1", "web", 1, [binding("n1", "bb-1", "git.example/a/web")]),
      project("p2", "web", 1, [binding("n2", "bb-2", null)]),
    ];
    expect(projectLabels(same, nodeName)).toEqual([
      "web — Локальный узел · git.example/a/web · bb-1",
      "web — сервер-2 · bb-2",
    ]);
  });
});

describe("каталог ui-projects", () => {
  it("русские строки есть на каждый ключ и не пусты", () => {
    expect(Object.keys(UI_PROJECTS_RU).sort()).toEqual([...UI_PROJECTS_KEYS].sort());
    expect(Object.values(UI_PROJECTS_RU).filter((text) => text.trim() === "")).toEqual([]);
  });
});
