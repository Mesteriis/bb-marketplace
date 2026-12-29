import type { makeTelegramTranslator } from "./i18n/index.tsx";

/** Свой автор называется на языке интерфейса. Признак — исходящее сообщение, а не текст имени. */
export const authorName = (message: { author: string; outgoing?: boolean }, tr: ReturnType<typeof makeTelegramTranslator>) =>
  message.outgoing ? tr("You") : message.author;
