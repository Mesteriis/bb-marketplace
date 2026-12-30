// P3D-01e (D843, п. 6): кто закрывает события хоста из `inbox`. Строка отмечается обработанной после своего обработчика, поэтому
// оборванный запуск дочитает её при следующем; обработанных строк хоста хранится не больше `INBOX_KEPT` — таблица не растёт без предела.
import { markInboxProcessed } from "../../storage/inbox.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

export const INBOX_KEPT = 200;

export interface InboxCloseDeps {
  readonly uow: UnitOfWork;
  readonly now: () => number;
  /** Событие — только повод прочитать тред: источник истины — сверка. */
  readonly handle: (event: { readonly name: string; readonly threadId: string }) => Promise<unknown>;
}

interface Pending {
  readonly id: string;
  readonly payload_json: string;
}

function eventOf(payloadJson: string): { name: string; threadId: string } {
  const p = JSON.parse(payloadJson) as { kind?: unknown; threadId?: unknown };
  return { name: typeof p.kind === "string" ? p.kind : "", threadId: typeof p.threadId === "string" ? p.threadId : "" };
}

/** Разбирает накопленные события хоста и подрезает обработанные. Отказ обработчика не держит строку: тред дочитает сверка. */
export async function closeHostEvents(deps: InboxCloseDeps): Promise<void> {
  const pending = deps.uow.read((rd) => rd.all<Pending>("SELECT id, payload_json FROM inbox WHERE source = 'bb' AND processed_at IS NULL ORDER BY received_ts, id"));
  for (const row of pending) {
    let result = "handled";
    try {
      await deps.handle(eventOf(row.payload_json));
    } catch {
      result = "handler_failed";
    }
    deps.uow.run((tx) => markInboxProcessed(tx, row.id, { now: deps.now(), result }));
  }
  deps.uow.run((tx) => {
    tx.run(
      "DELETE FROM inbox WHERE source = 'bb' AND processed_at IS NOT NULL AND id NOT IN (SELECT id FROM inbox WHERE source = 'bb' AND processed_at IS NOT NULL ORDER BY received_ts DESC, id DESC LIMIT ?)",
      [INBOX_KEPT],
    );
  });
}
