import type { makeTelegramTranslator } from "./i18n/index.tsx";

/** Свой автор называется на языке интерфейса. Признак — исходящее сообщение, а не текст имени. */
export const authorName = (message: { author: string; outgoing?: boolean }, tr: ReturnType<typeof makeTelegramTranslator>) =>
  message.outgoing ? tr("You") : message.author;

/** Ответ на своё сообщение — целая фраза без имени: «Вы» не склоняется вслед за предлогом. */
export const ownReplyHeading = (elsewhere: boolean, tr: ReturnType<typeof makeTelegramTranslator>) =>
  tr(elsewhere ? "Replying to your message in another conversation" : "Replying to your message");
