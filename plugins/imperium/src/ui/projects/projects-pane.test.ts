// P4-03, разбиение снимка по узлам (проверки 1, 4, 6). DOM — в tests/ui-shell/projects.test.tsx.
import { describe, expect, it } from "vitest";
import type { BindingRow, ProjectRow, ProjectsSnapshot, ServerNode } from "../ports.ts";
import { acceptsAssignments, groupByNode } from "./projects-pane.tsx";

const node = (nodeId: string, over: Partial<ServerNode> = {}): ServerNode =>
  ({ nodeId, name: nodeId, local: false, admission: "admitted", linkState: "up", confirmedAt: null, ...over });
const binding = (bindingId: string, nodeId: string, over: Partial<BindingRow> = {}): BindingRow =>
  ({ bindingId, rev: 1, nodeId, bbProjectId: `bb-${bindingId}`, state: "active", refState: "ok", repository: null, ...over });
const project = (projectId: string, name: string, ...bindings: BindingRow[]): ProjectRow => ({ projectId, name, rev: 1, bindings });
const shape = (snapshot: ProjectsSnapshot, showUnbound = false) =>
  groupByNode(snapshot, showUnbound).map((group) => [group.node.nodeId, group.rows.map((row) => `${row.project.projectId}:${row.binding.bindingId}`)]);

describe("группы по узлам", () => {
  it("(1) одноимённые проекты разных серверов — отдельные строки своих узлов; одинаковый локальный ID не слипается", () => {
    const snapshot = {
      nodes: [node("n1"), node("n2")],
      projects: [project("p1", "web", binding("b1", "n1", { bbProjectId: "bb-1" })), project("p2", "web", binding("b2", "n2", { bbProjectId: "bb-1" }))],
    };
    expect(shape(snapshot)).toEqual([["n1", ["p1:b1"]], ["n2", ["p2:b2"]]]);
  });
  it("один проект на двух узлах — строка в каждой группе", () => {
    const snapshot = { nodes: [node("n1"), node("n2")], projects: [project("p1", "web", binding("b1", "n1"), binding("b2", "n2"))] };
    expect(shape(snapshot)).toEqual([["n1", ["p1:b1"]], ["n2", ["p1:b2"]]]);
  });
  it("узлы без строк не показываются; привязка на неизвестный узел не теряется и не берёт назначений", () => {
    const groups = groupByNode({ nodes: [node("n1")], projects: [project("p1", "web", binding("b1", "n9"))] }, false);
    expect(groups.map((g) => [g.node.nodeId, acceptsAssignments(g.node)])).toEqual([["n9", false]]);
  });
  it("(6) снятая привязка скрыта, под «Показать недоступные» видна", () => {
    const snapshot = { nodes: [node("n1")], projects: [project("p1", "web", binding("b1", "n1", { state: "unbound" }), binding("b2", "n1"))] };
    expect(shape(snapshot)).toEqual([["n1", ["p1:b2"]]]);
    expect(shape(snapshot, true)).toEqual([["n1", ["p1:b1", "p1:b2"]]]);
  });
  it("локальный узел первым, остальные в порядке источника", () => {
    const snapshot = {
      nodes: [node("b"), node("a"), node("here", { local: true })],
      projects: [project("p1", "web", binding("b1", "b"), binding("b2", "a"), binding("b3", "here"))],
    };
    expect(groupByNode(snapshot, false).map((g) => g.node.nodeId)).toEqual(["here", "b", "a"]);
  });
});

describe("(4) назначения на узел", () => {
  it.each([
    ["admitted", true],
    ["draining", false],
    ["revoked", false],
    ["quarantined", false],
    ["pending", false],
  ] as const)("%s → %s", (admission, accepts) => {
    expect(acceptsAssignments(node("n1", { admission }))).toBe(accepts);
  });
});
