// Адаптер ClockPort (S-06): единственный источник «сейчас» для ядра.
import type { ClockPort } from "../../core/ports/index.ts";

/** `source` подменяется в тестах; по умолчанию — системные часы. */
export const createClock = (source: () => number = Date.now): ClockPort => ({ now: () => source() });

/** Часы с отложенным запуском: для драйвера сверки и повтора зонда (P3D-01e). Таймер не держит процесс. */
export const timerClock = (clock: ClockPort) => ({
  now: clock.now,
  schedule(delay: number, run: () => void): () => void {
    const timer = setTimeout(run, delay);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
});
