export const JOURNAL_HIDDEN_PREFIX = "request-deleted:event:";

// Некоррелированная выборка: SQLite строит множество номеров один раз на запрос.
const maskedEvents = (kind: "hidden" | "redacted") => {
  const path = kind === "hidden" ? "CASE WHEN json_type(m.value)='array' THEN '$' ELSE '$.hidden' END" : "'$.redacted'";
  return `(
    SELECT hidden.value FROM meta m, json_each(m.value, ${path}) hidden
    WHERE m.key >= '${JOURNAL_HIDDEN_PREFIX}' AND m.key < 'request-deleted:event;' AND hidden.type = 'integer'
  )`;
};
export const visibleJournalEvent = (alias: string) => `${alias}.seq NOT IN ${maskedEvents("hidden")}`;
export const readableJournalBody = (alias: string) => `${alias}.seq NOT IN ${maskedEvents("redacted")}`;
