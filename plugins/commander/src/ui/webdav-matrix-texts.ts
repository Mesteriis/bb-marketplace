/**
 * The footnotes and time values the capability screen shows for a WebDAV profile (the keys come from `core/webdav-matrix.ts`).
 * The screen merges them into its own tables; the keys shared with other protocols (`needs_probe`, `server_not_atomic`) keep
 * their text there.
 */
export const WEBDAV_NOTE: Record<string, string> = {
  move_create: "Файл пишется во временный файл рядом и публикуется командой MOVE с Overwrite: F и условиями If по версии; проверка подключения подтвердила все условия, окна проверки нет.",
  mkcol: "Каталог создаёт MKCOL: существующее имя сервер отвергает сам.",
  move_no_overwrite: "Переименование — MOVE с Overwrite: F; существующее имя не заменяется.",
  conditional_move: "Замена — MOVE по условию If с сильным ETag назначения; подтверждено проверкой подключения. Go x/net/webdav и rclone условия не соблюдают, Apache отдаёт слабый ETag — там замена не объявляется.",
  file_delete_conditional: "Удаляется только файл, по условию If с ETag; подтверждено проверкой. Каталог не удаляется: DELETE коллекции рекурсивен на всех проверенных серверах.",
  needs_probe_delete: "Файл не удаляется, пока проверка подключения не подтвердила условие If на DELETE: иначе файл, подменённый каталогом между проверкой и запросом, был бы удалён вместе с содержимым (DELETE рекурсивен). Каталог не удаляется никогда.",
};

export const WEBDAV_TIME_VALUE: Record<string, string> = {
  kept_dav: "сохраняется: свойство mtime-ns, привязанное к ETag (Apache), или заголовок X-OC-Mtime (rclone)",
  not_kept: "не сохраняется: время цели — время записи; синхронизация по размеру и времени даёт «неизвестно»",
};
