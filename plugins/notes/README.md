# Заметки

Плагин BB хранит записи в локальной базе SQLite плагина. Страница и инструменты агента notes_list, notes_add и notes_update работают с одними данными. Поиск выдаёт страницы по 50 записей.

Проверка: `npm ci`, `npm run check`, `npm run build`.

Вложения и связи хранятся в той же базе. notes_details возвращает метаданные вложений и связанные заметки, notes_connect создаёт двустороннюю связь. Для notes_list доступны фильтры projectId, personal и done.
notes_attach сохраняет вложение из base64. notes_file читает его порциями по 12 КиБ до nextOffset=null.
