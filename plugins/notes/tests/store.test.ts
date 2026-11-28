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
