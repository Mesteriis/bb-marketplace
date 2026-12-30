import { storageFail } from "../../core/storage/sql-port.ts";
import { bindCleaner, cleanerOf } from "../../core/storage/sanitizer.ts";
import { InvalidArgument, type UnitOfWork } from "../../core/storage/unit-of-work.ts";

const STOPPED = "Империум выгружен. Изменения прохода не сохранены.";
const REASON = "pipeline_unloaded";

/** После ожидания хоста проверяем выгрузку там же, где могла бы начаться запись. */
export function whileLoaded(uow: UnitOfWork, stopped: () => boolean): UnitOfWork {
  const guarded: UnitOfWork = {
    read: (work) => uow.read(work),
    run(work, options) {
      if (stopped()) return storageFail("invalid_argument", STOPPED, REASON);
      return uow.run((tx) => {
        if (stopped()) throw new InvalidArgument(STOPPED, REASON);
        return work(tx);
      }, options);
    },
  };
  bindCleaner(guarded, cleanerOf(uow));
  return guarded;
}

/** Дольше этого срока ждёт только исходный вызов. Сторож записи уже закрыт. */
export async function drainPipeline(pass: Promise<void> | undefined): Promise<void> {
  if (pass === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<void>((done) => { timer = setTimeout(done, 5_000); });
    await Promise.race([pass, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
