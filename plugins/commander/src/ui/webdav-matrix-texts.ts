/**
 * The footnotes and time values the capability screen shows for a WebDAV profile (the keys come from `core/webdav-matrix.ts`).
 * The screen merges them into its own tables; the keys shared with other protocols (`needs_probe`, `server_not_atomic`) keep
 * their text there.
 */
export const WEBDAV_NOTE: Record<string, string> = {
  move_create: "Файл пишется во временный файл рядом и публикуется командой MOVE с Overwrite: F: сервер сам отказывает, если имя занято, окна проверки нет.",
  mkcol: "Каталог создаёт MKCOL: существующее имя сервер отвергает сам.",
  move_no_overwrite: "Переименование — MOVE с Overwrite: F; существующее имя не заменяется.",
  conditional_move: "Замена — MOVE по условию If с ETag назначения; подтверждено проверкой подключения (Apache). Go x/net/webdav и rclone условия не соблюдают — там замена не объявляется.",
  file_delete_conditional: "Удаляется только файл, по условию If с ETag; подтверждено проверкой. Каталог не удаляется: DELETE коллекции рекурсивен на всех проверенных серверах.",
  file_delete_window: "Удаляется только файл. Условие If на DELETE проверка не подтвердила: изменение между проверкой и удалением потеряется. Каталог не удаляется: DELETE коллекции рекурсивен, поэтому запрос не отправляется.",
};

export const WEBDAV_TIME_VALUE: Record<string, string> = {
  kept_dav: "сохраняется: свойство mtime-ns, привязанное к ETag (Apache), или заголовок X-OC-Mtime (rclone)",
  not_kept: "не сохраняется: время цели — время записи; синхронизация по размеру и времени даёт «неизвестно»",
};
