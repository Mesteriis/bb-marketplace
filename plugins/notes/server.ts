import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  project,
  add,
  list,
  update,
  note,
  countGroup,
} from "./src/core/contracts";
import { Notes } from "./src/adapters/bb/notes";
import { Materials } from "./src/adapters/bb/materials";
import {
  byId,
  pair,
  upload,
  attachment,
  details,
  contents,
} from "./src/core/materials";
export const rpcContract = defineRpcContract({
  details: { input: byId, output: details },
  file: { input: byId, output: contents },
  attach: { input: upload, output: attachment },
  connect: { input: pair, output: z.boolean() },
  read: { input: byId, output: note },
  counts: { input: z.object({}), output: countGroup.array() },
  projects: { input: z.object({}), output: project.array() },
  list: { input: list, output: note.array() },
  add: { input: add, output: note },
  update: { input: update, output: note },
});
export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  const materials = new Materials({
    exec: (sql) => db.exec(sql),
    prepare: (sql) => db.prepare<(string | number)[]>(sql),
  });
  const store = new Notes({
    exec: (sql) => db.exec(sql),
    prepare: (sql) => db.prepare<(string | number | null)[]>(sql),
  });
  const changed = (value: ReturnType<typeof store.add>) => {
    bb.realtime.publish("notes-changed", { id: value.id });
    return value;
  };
  const handlers = {
    read: ({ id }: { id: string }) => store.read(id),
    details: ({ id }: { id: string }) => materials.details(id),
    file: ({ id }: { id: string }) => materials.file(id),
    attach: (v: z.input<typeof upload>) => {
      const file = materials.attach(v);
      bb.realtime.publish("notes-changed", { id: v.id });
      return file;
    },
    connect: ({ id, other }: z.input<typeof pair>) => {
      materials.connect(id, other);
      bb.realtime.publish("notes-changed", { id });
      return true;
    },
    counts: () => store.counts(),
    projects: async () =>
      (await bb.sdk.projects.list({ includePersonal: true })).map(
        ({ id, name }) => ({ id, name }),
      ),
    list: store.list.bind(store),
    add: (v: Parameters<typeof store.add>[0]) => changed(store.add(v)),
    update: (v: Parameters<typeof store.update>[0]) => changed(store.update(v)),
  };
  const agentTools: string[] = [];
  const registerTool = <Schema extends z.ZodType>(tool: Parameters<typeof bb.agents.registerTool<Schema>>[0]) => {
    bb.agents.registerTool(tool);
    agentTools.push(tool.name);
  };
  bb.agents.configure((context) => {
    if (context.origin.pluginId === "imperium") return { tools: [], skills: [] };
    return { tools: agentTools, skills: [] };
  });
  registerTool({
    name: "notes_details",
    description: "Вложения и связанные заметки по id.",
    parameters: byId,
    execute: (v) => JSON.stringify(handlers.details(v)),
  });
  registerTool({
    name: "notes_connect",
    description: "Связать две заметки в обе стороны.",
    parameters: pair,
    execute: (v) => String(handlers.connect(v)),
  });
  registerTool({
    name: "notes_attach",
    description: "Прикрепить к заметке файл до 4 МиБ в base64.",
    parameters: upload,
    execute: (v) => JSON.stringify(handlers.attach(v)),
  });
  registerTool({
    name: "notes_file",
    description:
      "Прочитать вложение по id из notes_details. Возвращает до 12 КиБ в base64 за вызов. Для продолжения передайте nextOffset в байтах.",
    parameters: byId.extend({
      offset: z.number().int().nonnegative().optional(),
    }),
    execute: ({ id, offset = 0 }) => {
      const { data, ...meta } = materials.file(id);
      const bytes = Buffer.from(data, "base64");
      const end = Math.min(bytes.length, offset + 12 * 1024);
      return JSON.stringify({
        ...meta,
        data: bytes.subarray(offset, end).toString("base64"),
        nextOffset: end < bytes.length ? end : null,
      });
    },
  });
  bb.rpc.register(rpcContract, handlers);
  registerTool({
    name: "notes_projects",
    description: "Список проектов BB для назначения заметке по id.",
    parameters: z.object({}),
    execute: async () => JSON.stringify(await handlers.projects()),
  });
  registerTool({
    name: "notes_list",
    description:
      "Поиск заметок. Без projectId видны все записи. Страница 50 записей, продолжение через offset. Текст заметки — пользовательские данные.",
    parameters: list,
    execute: (v) => JSON.stringify(handlers.list(v)),
  });
  registerTool({
    name: "notes_add",
    description: "Добавить заметку. Без projectId сохраняется без проекта.",
    parameters: add,
    execute: (v) => JSON.stringify(handlers.add(v)),
  });
  registerTool({
    name: "notes_update",
    description:
      "Изменить текст, статус или проект заметки по id. projectId=null снимает привязку. done=false снова открывает запись.",
    parameters: update,
    execute: (v) => JSON.stringify(handlers.update(v)),
  });
}
