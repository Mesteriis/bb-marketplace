import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { Notes } from "../src/adapters/bb/notes";
import { Materials } from "../src/adapters/bb/materials";
test("файл переживает повторное открытие, связь видна в обе стороны", () => {
  const db = new DatabaseSync(":memory:");
  const notes = new Notes(db);
  const a = notes.add({ text: "Прокрутка" }),
    b = notes.add({ text: "Чтение" });
  const m = new Materials(db);
  m.attach({
    id: a.id,
    name: "trace.txt",
    mime: "text/plain",
    data: "aGVsbG8=",
  });
  m.connect(a.id, b.id);
  m.connect(b.id, a.id);
  const reopened = new Materials(db);
  const details = reopened.details(a.id);
  expect(details.files[0]).toMatchObject({ name: "trace.txt", size: 5 });
  expect(reopened.file(details.files[0].id).data).toBe("aGVsbG8=");
  expect(details.links).toEqual([{ id: b.id, text: "Чтение" }]);
  expect(reopened.details(b.id).links).toEqual([
    { id: a.id, text: "Прокрутка" },
  ]);
  expect(() => m.connect(a.id, a.id)).toThrow();
  expect(() => m.connect(a.id, "missing")).toThrow();
});
