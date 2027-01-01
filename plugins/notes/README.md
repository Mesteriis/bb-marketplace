# Заметки

Плагин BB хранит записи в локальной базе SQLite плагина. Страница и инструменты агента notes_list, notes_add и notes_update работают с одними данными. Поиск выдаёт страницы по 50 записей.

Проверка: `npm ci`, `npm run check`, `npm run build`.

Вложения и связи хранятся в той же базе. notes_details возвращает метаданные вложений и связанные заметки, notes_connect создаёт двустороннюю связь. Для notes_list доступны фильтры projectId, personal и done.
notes_attach сохраняет вложение из base64. notes_file читает его порциями по 12 КиБ до nextOffset=null.

## Git и установка

Эту версию поддерживает организация [avm-bb](https://github.com/avm-bb). [Исходники плагина](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/notes) находятся в [bb-marketplace](https://github.com/avm-bb/bb-marketplace) в ветке `main`.

Если магазин `mesteriis` ещё не подключён, добавьте его один раз.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Установите плагин из этого магазина.

```sh
bb plugin install makosh-notes@mesteriis
```
