// К1-seed (T1575): посев встроенных конвейеров при старте плагина. Каталог моделей читает хост — долго и не всегда сразу, поэтому
// старт его не ждёт, а отказ повторяется. Правила посева — в `orchestration/pipeline/seed.ts`.
import { randomUUID } from "node:crypto";
import { BUILTIN_IDS, BUILTINS, incompleteSeedCatalog, seedBuiltin, type BuiltinId, type SeedInput, type Seeded } from "../../core/orchestration/pipeline/seed.ts";
import type { ModelCatalog } from "../../core/ports/roster.ts";
import { safeLog } from "./events.ts";
import type { TransportsContext } from "./imperium-start.ts";

export interface PipelineSeedOptions extends Pick<SeedInput, "templates" | "grantable"> {
  readonly catalog: () => Promise<ModelCatalog | null>;
}

/** Паузы повтора; после последней — она же: нужной модели у аккаунта может не быть никогда. */
const PAUSES_MS = [60_000, 120_000, 300_000, 600_000];

/** Что сказать в журнал; повтор той же строки не пишется. */
function lineOf(id: BuiltinId, done: Seeded | null): string {
  const label = `Конвейер «${BUILTINS[id].title}»`;
  if (done === null) return `${label} не записан: отказ хранилища`;
  if (done.ok) return `${label}: ${done.outcome}`;
  return `${label} не поставлен: ${done.reason}${done.missing === undefined ? "" : ` (${done.missing.join(", ")})`}`;
}

function canRefresh(catalog: ModelCatalog | null, states: ReadonlyMap<BuiltinId, Seeded | null>): boolean {
  return catalog !== null && incompleteSeedCatalog(catalog) && [...states.values()].some((one) =>
    one?.ok === true && one.outcome !== "archived" && one.outcome !== "owner_edited");
}

export function createPipelineSeed(options: PipelineSeedOptions) {
  const last = new Map<BuiltinId, Seeded | null>();
  const said = new Map<BuiltinId, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failed = 0;

  function write(ctx: TransportsContext, catalog: ModelCatalog | null, id: BuiltinId): Seeded | null {
    try {
      const done = ctx.storage.uow.run((tx) => seedBuiltin(tx, {
        catalog, templates: options.templates, grantable: options.grantable, originNodeId: ctx.nodeId, now: ctx.clock.now(), newId: randomUUID,
      }, id));
      return done.ok ? done.value : null;
    } catch {
      // Причина не выводится: в ней могли бы оказаться значения записи.
      return null;
    }
  }

  function record(ctx: TransportsContext, id: BuiltinId, done: Seeded | null): void {
    last.set(id, done);
    const line = lineOf(id, done);
    if (line === said.get(id)) return;
    said.set(id, line);
    safeLog((text) => ctx.bb.log[done?.ok === true ? "info" : "warn"](text))(line);
  }

  async function run(ctx: TransportsContext): Promise<void> {
    const catalog = await options.catalog().catch(() => null);
    if (ctx.stopping()) return;
    for (const id of BUILTIN_IDS) record(ctx, id, write(ctx, catalog, id));
    const complete = BUILTIN_IDS.every((id) => last.get(id)?.ok);
    if (complete && !canRefresh(catalog, last)) return;
    timer = setTimeout(() => void run(ctx), PAUSES_MS[Math.min(failed++, PAUSES_MS.length - 1)]);
    timer.unref?.();
  }

  return {
    /** Чем кончился последний посев; `null` — ещё не кончался либо хранилище отказало. */
    status: (id: BuiltinId = "development"): Seeded | null => last.get(id) ?? null,
    /** Почему конвейера нет, словами `view.pipelines`; `null` — отказа не было. */
    refusal: (id: BuiltinId = "development") => {
      const done = last.get(id);
      if (done === null) return { reason: "storage_unavailable" as const, missing: [] };
      return done === undefined || done.ok ? null : { reason: done.reason, missing: done.missing ?? [] };
    },
    transports: (ctx: TransportsContext): void => {
      ctx.bb.onDispose(() => clearTimeout(timer));
      if (ctx.storage.safeMode.current() === null) void run(ctx);
    },
  };
}
