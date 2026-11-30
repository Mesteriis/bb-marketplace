# Commander Extension SDK

Приватный пакет для TypeScript-расширений Commander, API 1. Подключайте
`@makosh/commander-extension-sdk` локальной зависимостью из каталога SDK
(например, `file:../sdk` из соседнего пакета) и импортируйте `defineExtension`
из пакета. Рабочая копия Commander с установленными зависимостями нужна
для сборки: SDK использует те же схемы `src/core` и тот же Zod, что и хост.

Соберите точку входа расширения в один Node-бандл. Из каталога расширения
выполните `node ../sdk/scripts/bundle-extension.mjs src/index.ts dist/index.mjs`.
Шаблон включает SDK и Zod в бандл и пишет полный текст лицензии Zod в
`dist/THIRD_PARTY_NOTICES`. Если расширение встраивает другие зависимости,
передайте после пути к бандлу пути к файлам их лицензий. Включите бандл и
файл уведомлений в готовый пакет. Укажите `dist/index.mjs` в `entry.main`
манифеста. Для запуска Commander использует Node хоста.

Вызовите `defineExtension` один раз в точке входа. SDK читает кадры из stdin
и отправляет их в fd 3. Commander записывает stdout и stderr в журнал
расширения, в том числе вывод до `defineExtension` и вывод дочерних процессов,
которые наследуют эти потоки. Протокольный дескриптор потомкам не передаётся.
На macOS SDK переоткрывает канал с `CLOEXEC` и закрывает исходный fd 3.
На остальных платформах используется защита от наследования в Node.
При несовместимом API SDK отправляет свой `hello`, чтобы Commander мог
зафиксировать состояние `incompatible`. При несовместимости, недоступном
fd 3 или неисправимом нарушении протокола SDK завершает работу с кодом 1
и пишет причину в stderr.

- `ViewerImpl.open(file)` возвращает начальный массив `blocks`, необязательный
  `total` и, для больших документов, `window(from, count, file)`. Без
  `window` SDK отдаёт окна из готового массива. Для динамических окон
  используйте переданный им `file`: он действует в рамках текущего запроса.
  Пустое окно при неизвестном `total` обозначает конец документа.
  SDK хранит до 64 открытых документов. Следующее открытие закрывает самый
  старый. Запрос окна закрытого документа возвращает `not_found`.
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
тестовое дерево, доступное по открытой конфигурации профиля. При отказе CLI
показывает последние 4096 байт stderr провайдера.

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

A viewer may set `totalLines` alongside `total` (the number of blocks) so the
Commander footer can show the source line range. All blocks may set a plain
text `title` of up to 120 characters. A tree node may set an absolute byte
`range` to link it to a hex block in the same window.

A network provider starts TLS and waits for the socket's `secureConnect`
event before asking for credentials. Use the helper on the socket that will
receive the credentials:

```ts
import { tlsLeafEvidence } from "@makosh/commander-extension-sdk";

const secret = await params.provider.secret(tlsLeafEvidence(socket));
```

The bytes contain a UTF-8 JSON object keyed by the `secret` fields in
`profileSchema`. With a pin, Commander compares the reported leaf digest to
the saved pin. Without a pin, Commander requires a reported successful TLS
authorization. The extension is responsible for verifying and using the same
socket. For a profile with explicit consent to an open channel, call
`params.provider.secret()` without TLS evidence.

For requests that do not fetch a credential, attest the socket before returning
a result. Call this for each operation, including when reusing a socket:

```ts
await params.provider.confirmTls(socket);
```

The SDK reads the current TLS evidence and sends `host.tls` for this request's
handle. The host rejects a missing or invalid attestation. Passing evidence to
`params.provider.secret(...)` satisfies the same check when fetching a secret.

A provider contribution can declare `"address": "none"` in its manifest.
Omitting the field selects `"network"`. For `address: "none"`, provider
requests carry `provider.address === "none"` and `provider.config` contains
only the declared public fields, such as a repository path and a commit ref.
The profile has no host, port, username or TLS settings. Do not call
`confirmTls` for it. If its schema declares secret fields, call
`provider.secret()` without TLS evidence. Connections made by the extension
itself are outside Commander's checks in this mode.
