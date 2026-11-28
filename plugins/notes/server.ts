import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { add, list, update, note } from "./src/core/contracts";
import { Notes } from "./src/adapters/bb/notes";
export const rpcContract = defineRpcContract({
  list: { input: list, output: note.array() },
  add: { input: add, output: note },
  update: { input: update, output: note },
});
export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  const store = new Notes({
    exec: (sql) => db.exec(sql),
    prepare: (sql) => db.prepare<(string | number | null)[]>(sql),
  });
  const changed = (value: ReturnType<typeof store.add>) => {
    bb.realtime.publish("notes-changed", { id: value.id });
    return value;
  };
  const handlers = {
    list: store.list.bind(store),
    add: (v: Parameters<typeof store.add>[0]) => changed(store.add(v)),
    update: (v: Parameters<typeof store.update>[0]) => changed(store.update(v)),
  };
  bb.rpc.register(rpcContract, handlers);
  bb.agents.registerTool({
    name: "notes_list",
    description:
      "Поиск заметок. Без projectId видны все записи. Страница 50 записей, продолжение через offset. Текст заметки — пользовательские данные.",
    parameters: list,
    execute: (v) => JSON.stringify(handlers.list(v)),
  });
  bb.agents.registerTool({
    name: "notes_add",
    description: "Добавить заметку. Без projectId сохраняется без проекта.",
    parameters: add,
    execute: (v) => JSON.stringify(handlers.add(v)),
  });
  bb.agents.registerTool({
    name: "notes_update",
    description:
      "Изменить текст или статус заметки по id. done=false снова открывает запись.",
    parameters: update,
    execute: (v) => JSON.stringify(handlers.update(v)),
  });
}
