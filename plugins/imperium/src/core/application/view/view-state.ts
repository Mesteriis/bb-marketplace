// `view.load` / `view.save` (P4-02): настройки вида в `kv` (ADR-0004 B8). Это не домен: ни единицы работы, ни
// `command_log`, ни прав здесь нет (ADR-0006 §1 — о доменном состоянии), поэтому операции не проходят `registerOperation`.
// Регистрацию RPC подключает P3C-06.
import { z } from "zod";
import type { KvPort } from "../../storage/kv-port.ts";

export const VIEW_KEY = "imperium.view";
/** Флаг интерфейса, а не хранилище: намного ниже предела хоста в 256 КБ на значение. */
const MAX_VIEW_CHARS = 16_384;

const id = z.string().min(1).max(200);

/** Только ID проекта, фильтры, ширины (свёрнутость) и пояс времени; прокрутка остаётся у клиента. Лишнее поле — отказ. */
export const viewSchema = z
  .strictObject({
    projectId: id.nullable(),
    filters: z.record(z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), z.array(id).max(100)),
    panes: z.strictObject({ leftCollapsed: z.boolean(), rightCollapsed: z.boolean() }).nullable(),
    // Только длина и знаки: существует ли пояс, проверяет установка в интерфейсе средствами `Intl`.
    timeZone: z.string().min(1).max(64).regex(/^[A-Za-z0-9_+/-]+$/).optional(),
  })
  .refine((view) => JSON.stringify(view).length <= MAX_VIEW_CHARS, "view_too_large");

export const viewSnapshotSchema = z.strictObject({ rev: z.number().int().min(0), view: viewSchema });

export type ViewRecord = z.infer<typeof viewSnapshotSchema>;

const empty = (): ViewRecord => ({ rev: 0, view: { projectId: null, filters: {}, panes: null } });

export function createViewOperations(kv: KvPort) {
  // Повреждённое или чужое значение читается как пустое: настройку вида проще задать заново, чем останавливать вкладку.
  const load = async (): Promise<ViewRecord> => {
    const stored = viewSnapshotSchema.safeParse(await kv.get(VIEW_KEY));
    return stored.success ? stored.data : empty();
  };
  let queue: Promise<unknown> = Promise.resolve();
  return {
    load,
    /** Записи идут по очереди: `kv` не даёт транзакции на «прочитать ревизию и записать». */
    save(input: unknown): Promise<{ rev: number }> {
      const result = queue.then(async () => {
        const view = viewSchema.parse(input);
        const rev = (await load()).rev + 1;
        await kv.set(VIEW_KEY, { rev, view });
        return { rev };
      });
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
