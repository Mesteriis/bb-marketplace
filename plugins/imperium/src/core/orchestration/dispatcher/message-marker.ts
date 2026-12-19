// Маркер корреляции сообщения (ADR-0003 §4, T107): строит вызывающая сторона (orchestration), `<id>` = `outbox.id`.
// Формат совпадает с проверкой адаптера (ровно один `⟦imperium:msg:<id>⟧`); `outbox.id` сохраняется для сверки (P3D-03).
export const MESSAGE_MARKER_PATTERN = /⟦imperium:msg:[^⟧]+⟧/;

const ID_OK = /^[^⟦⟧\s]+$/;

export function buildMessageMarker(outboxId: string): string {
  if (!ID_OK.test(outboxId)) throw new Error("message_marker_id_invalid");
  return `⟦imperium:msg:${outboxId}⟧`;
}

/** Текст сообщения с одним маркером в конце; текст, уже содержащий маркер, отвергается. */
export function withMessageMarker(outboxId: string, text: string): string {
  if (MESSAGE_MARKER_PATTERN.test(text)) throw new Error("message_marker_present");
  return `${text}\n${buildMessageMarker(outboxId)}`;
}
