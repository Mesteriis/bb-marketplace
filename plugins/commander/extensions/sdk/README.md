# Commander Extension SDK

Приватный пакет для TypeScript-расширений Commander, API 1. Подключайте
`@makosh/commander-extension-sdk` локальной зависимостью из каталога SDK
(например, `file:../sdk` из соседнего пакета) и импортируйте `defineExtension`
из пакета. Рабочая копия Commander с установленными зависимостями нужна
для сборки: SDK использует те же схемы `src/core` и тот же Zod, что и хост.

Соберите точку входа расширения в один Node-бандл (например, Rolldown с
`--platform node --format esm --file dist/index.mjs`). Включите SDK и Zod в
бандл. Укажите `dist/index.mjs` в `entry.main` и положите готовый бандл рядом
с `commander-extension.json` согласно этому пути. Для запуска такого пакета
достаточно Node на хосте.

Вызовите `defineExtension` один раз в точке входа. С этого момента
`console.log` и `process.stdout.write` пишут в stderr. До вызова используйте
stderr для диагностического вывода.

- `ViewerImpl.open(file)` возвращает начальный массив `blocks`, необязательный
  `total` и, для больших документов, `window(from, count, file)`. Без
  `window` SDK отдаёт окна из готового массива. Для динамических окон
  используйте переданный им `file`: он действует в рамках текущего запроса.
  Пустое окно при неизвестном `total` обозначает конец документа.
- `file.read(offset, length)` запрашивает у Commander байты, доступные для
  текущего файла. Смещение можно передать безопасным целым, `bigint` или
  десятичной строкой. Дожидайтесь завершения чтения перед следующим.
  `file.signal` передаёт отмену от хоста.
- Методы `ProviderImpl` получают параметры запроса и `AbortSignal`. `read`
  возвращает `Uint8Array` размером до запрошенного `length`. Если для
  подключения нужен секрет, запросите его через `params.provider.secret()`.
  SDK очищает полученный буфер после завершения запроса. Исключения
  реализации возвращаются как ошибка запроса с общим сообщением.

## Проверка провайдера

Из каталога плагина соберите CLI командой `npm run build --prefix extensions/sdk`.
Вызовите `./extensions/sdk/dist/conformance-cli.mjs conformance <dir> [fixture.json]`
(имя команды в `bin` пакета — `commander-ext`). CLI запускает готовый пакет и
проверяет его по протоколу на заранее подготовленных данных. Используйте
тестовое дерево, доступное по открытой конфигурации профиля.

По умолчанию ожидаемые данные читаются из `<dir>/commander-conformance.json`.
Необязательный `kind` выбирает провайдера, если их объявлено несколько.
Необязательный `config` передаётся как открытые настройки профиля.
`capabilities` проверяется по ответу `probe`. Для каждого каталога из
`directories` сверяются все страницы `list` и результат `stat` каждой
записи. `missing` должен дать `null`. Каждый элемент `reads` задаёт
смещение, длину и точные ожидаемые байты в Base64.

```json
{
  "capabilities": { "list": "yes", "stat": "yes", "read": "yes", "seek": "yes", "probe": "yes" },
  "directories": [
    {
      "path": { "segments": [] },
      "entries": [{ "name": { "t": "sample.txt" }, "kind": "file", "size": "6" }]
    }
  ],
  "missing": { "segments": [{ "t": "missing" }] },
  "reads": [
    { "path": { "segments": [{ "t": "sample.txt" }] }, "offset": "2", "length": 3, "base64": "Y2Rl" }
  ]
}
```
