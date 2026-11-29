import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { Notes } from "../src/adapters/bb/notes";
test("общий и проектный списки, поиск, правка и повторное открытие", () => {
  const db = new DatabaseSync(":memory:");
  const notes = new Notes(db);
  const personal = notes.add({ text: "Аниме" });
  const bug = notes.add({ text: "Баг", projectId: "alpha" });
  expect(personal.projectId).toBeNull();
  expect(notes.list({ projectId: "alpha" }).map((n) => n.text)).toEqual([
    "Баг",
  ]);
  expect(notes.list({ query: "аниме" }).map((n) => n.text)).toEqual(["Аниме"]);
  notes.update({ id: bug.id, text: "Исправить поиск", done: true });
  expect(new Notes(db).list({})[0]).toMatchObject({
    text: "Исправить поиск",
    done: true,
  });
  expect(notes.update({ id: bug.id, done: false }).done).toBe(false);
});
test("назначение, перенос и снятие проекта у существующей записи", () => {
  const notes = new Notes(new DatabaseSync(":memory:"));
  const { id } = notes.add({ text: "почта" });
  expect(notes.update({ id, projectId: "alpha" }).projectId).toBe("alpha");
  expect(notes.update({ id, done: true }).projectId).toBe("alpha");
  expect(notes.update({ id, projectId: "beta" }).projectId).toBe("beta");
  expect(notes.list({ projectId: "alpha" })).toEqual([]);
  expect(notes.list({ projectId: "beta" })).toHaveLength(1);
  expect(notes.update({ id, projectId: null })).toMatchObject({
    projectId: null,
    text: "почта",
    done: true,
  });
});
test("счётчики по проектам и состояниям", () => {
  const notes = new Notes(new DatabaseSync(":memory:"));
  notes.add({ text: "Аниме" });
  notes.add({ text: "Прокрутка", projectId: "telegram", done: true });
  expect(notes.counts()).toEqual([
    { projectId: null, done: false, count: 1 },
    { projectId: "telegram", done: true, count: 1 },
  ]);
});
