// Адаптер ClockPort (S-06): единственный источник «сейчас» для ядра.
import type { ClockPort } from "../../core/ports/index.ts";

/** `source` подменяется в тестах; по умолчанию — системные часы. */
export const createClock = (source: () => number = Date.now): ClockPort => ({ now: () => source() });
