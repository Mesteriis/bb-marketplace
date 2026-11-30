# Commander, этап 3: расширения — план реализации

> **Для исполнителей:** обязательный навык — superpowers:subagent-driven-development (рекомендуется) или superpowers:executing-plans. Шаги отмечаются чекбоксами (`- [ ]`). Каждая задача — срез `S3x` по конвейеру Commander: бриф → исполнитель в подтреде → ревью → слияние `--no-ff` в ветку этапа.

**Цель:** расширения Commander отдельными пакетами — формат, протокол, хост процессов, менеджер, просмотрщики и провайдер только на чтение, SDK и три примера.

**Архитектура:** каждое расширение — отдельный процесс (Node-скрипт или нативный бинарь), который говорит с Commander кадрами через stdin и fd 3. Это тот же кадровый формат, что у helper'ов архивов и SMB. Схемы manifest, сообщений и документа просмотрщика живут в `src/core`. Запуск процессов, хранилище пакетов и RPC — в `src/adapters/bb`. Просмотрщик возвращает документ, а рисует его Commander. Провайдер регистрируется в существующем реестре протоколов.

**Стек:** TypeScript, zod, vitest; `experimental_spawnHostProcess` (`@get-bb/plugin-sdk/process`); SQLite (миграции `migrations.ts`); Rust для примера-просмотрщика бинарников.

**Спецификация:** [`docs/design/stage-3-extensions.md`](../design/stage-3-extensions.md), решение — [ADR 0004](../adr/0004-extensions.md). Утверждены владельцем 2026-11-29. Исполнители читают её вместе с планом; разделы указаны как §N.

## Общие ограничения

- `src/core` и `src/ui` без кода хоста; `tests/architecture.test.ts` не ослаблять.
- Расширение не исполняется в окне BB; никакого HTML/SVG/JS от расширения в UI (§2 анти-цели).
- При установке не выполняются скрипты пакета и ничего не скачивается, кроме git-источника (§6.1, §6.5).
- Права на endpoint'ы проверяет Commander; секрет профиля уходит только своему расширению и только на время подключения (§6.4).
- Провайдер-расширение на этапе 3 — только чтение: list, stat, read со смещением, probe (§11.2).
- Процессы расширений — только на хосте сервера Commander (§11.3); один процесс на версию расширения (§11.4).
- Управление расширениями — только RPC владельца; агентских инструментов и CLI для установки/включения/обновления/отката нет (§11.5).
- Источник установки: каталог, архив `.tgz`/`.zip`, git-URL с ref; приватные репозитории — не цель (§11.6).
- Агенту для просмотра достаточно права `read` на endpoint (§11.7).
- Всё, что нужно сборке плагина при установке из git, — в `dependencies`; перед релизом проверка `npm ci --omit=dev && bb plugin build` на чистой копии.
- Каждая новая зависимость — в `THIRD_PARTY_NOTICES.md` в том же срезе; лицензии совместимы с MIT; код Xplorer next (AGPL) не копировать.
- `PLUGIN_OVERVIEW.md` ≤ 4000 знаков; `bb.description`, обзор и `marketplace.json` меняются вместе.
- Ожидаемые значения в тестах — литералы из спецификации и плана, не вычисляются проверяемым кодом.

## Фокус ревью

Пять случаев, которые спецификация подразумевает, но легко пропустить. Тест на каждый — в задаче-владельце.

1. **Расширение пишет мусор или кадр сверх лимита в fd 3** → `extension_failed/protocol_error`, процесс остановлен, Commander жив. Вывод в stdout попадает в журнал. Тест в задаче 4.
2. **Просмотр огромного или бесконечного документа** (миллион строк исходника, бинарник на 5 ГиБ) → документ отдаётся окнами, память Commander не растёт пропорционально файлу. Тест в задаче 6.
3. **Обновление расширения, пока открыт его просмотр или идёт задание** → открытый просмотр и задание доживают на старой версии, новый просмотр идёт на новой, после закрытия старый процесс остановлен. Тест в задаче 5.
4. **Два расширения объявляют один `kind` провайдера или одинаковый `id`** → вторая установка отказывает с понятной причиной; ничего не перезаписано. Тест в задаче 5.
5. **Агент открывает файл просмотрщиком на endpoint'е без права `read`** → отказ до запуска процесса расширения, расширение файла не видит. Тест в задаче 6.

---

### Задача 1 (S32): Спецификация и ADR в репозитории, общий кадровый кодек

**Files:**
- Create: `docs/design/stage-3-extensions.md` (копия утверждённого дизайна), `docs/adr/0004-extensions.md`, `docs/plans/stage-3.md` (этот план)
- Create: `src/core/wire/frames.ts` — перенос `FrameDecoder`, `encodeControl`, `encodeData`, `FRAME_LIMITS`, `ProtocolError`, `type Frame` из `src/core/wire/archive-protocol.ts`
- Modify: `src/core/wire/archive-protocol.ts` (реэкспорт из `frames.ts`, поведение то же), импорты в `archive-helper.ts`, `smb-helper.ts`
- Test: существующие тесты helper'ов архивов и SMB без изменений

**Interfaces:**
- Produces: `src/core/wire/frames.ts` с теми же именами и сигнатурами, что сейчас экспортирует `archive-protocol.ts` для кадров.

- [ ] **Шаг 1:** ADR 0004 — решение «вариант B» (§4), доверие (§5, §6.5), граница с этапом 4 (§10); статус «принят 2026-11-29».
- [ ] **Шаг 2:** Перенести кодек в `frames.ts` без изменения поведения.
- [ ] **Шаг 3:** `npm run check` — те же 2431 тест зелёные; `cargo test` helper'ов не затронут.
- [ ] **Шаг 4:** Коммит `refactor(commander): S32 — shared frame codec; stage 3 design, ADR 0004, plan`.

### Задача 2 (S33): Manifest и согласование версий API

**Files:**
- Create: `src/core/extension/manifest.ts`, `src/core/extension/api-version.ts`
- Test: `src/core/extension/manifest.test.ts`, `src/core/extension/api-version.test.ts`

**Interfaces:**
- Produces:
  - `ExtensionManifest` (zod) — поля §6.1: `id`, `name`, `version`, `description`, `author`, `api`, `entry`, `contributes`, `permissions`.
  - `parseManifest(json: unknown): { ok: true; manifest: ExtensionManifest } | { ok: false; reason: ManifestRefusal; detail: string }`.
  - `ManifestRefusal = "schema" | "reserved_kind" | "platform_missing"`.
  - `COMMANDER_EXTENSION_API = 1`.
  - `negotiateApi(range: string, offered: number = COMMANDER_EXTENSION_API): { ok: true; version: number } | { ok: false; reason: "incompatible" }`.
  - `pickBinary(entry, platform: string, arch: string): string | null`.

- [ ] **Шаг 1:** Тесты с литералами.
  - Валидный manifest `node` и `native` разбираются.
  - `contributes.metadata` и `contributes.commands` → `reserved_kind`.
  - `id` вида `../x` → `schema`.
  - `negotiateApi("^1")` → `{ok:true,version:1}`; `negotiateApi("^2")` → `incompatible`; `negotiateApi(">=1 <3")` → 1.
  - `pickBinary({kind:"native",binaries:{"darwin-arm64":"bin/x"}},"darwin","arm64")` → `"bin/x"`; для `linux/x64` → `null`.
- [ ] **Шаг 2:** Тесты красные.
- [ ] **Шаг 3:** Реализация. Диапазон semver разбирается своей небольшой функцией или зависимостью с MIT-лицензией (решает исполнитель, записать в notices).
- [ ] **Шаг 4:** Тесты зелёные, `npm run check`.
- [ ] **Шаг 5:** Коммит.

### Задача 3 (S34): Протокол сообщений и документ просмотрщика

**Files:**
- Create: `src/core/wire/extension-protocol.ts`, `src/core/extension/viewer-document.ts`, `src/core/extension/viewer-match.ts`
- Test: соответствующие `*.test.ts`

**Interfaces:**
- Consumes: `frames.ts` (задача 1).
- Produces:
  - `EXT_PROTOCOL_VERSION = 1`.
  - `ExtMessage` (zod union): `hello {api, kinds}`, `request {id, method, params}`, `response {id, result | error}`, `event {id, progress}`, `cancel {id}`.
  - Двоичные куски — `encodeData` с `id` запроса.
  - Методы Commander → расширение: `viewer.open {file, viewerId}`, `viewer.window {docId, from, count}`, `viewer.close {docId}`, `provider.list`, `provider.stat`, `provider.read`, `provider.probe`.
  - Методы расширение → Commander (обратные запросы): `host.read {fileHandle, offset, length}`, `host.secret {profileHandle}` (только провайдеру своего профиля).
  - `ViewerDocument {docId, total?: number, blocks}`.
  - `ViewerBlock = text{lang?, lines, tokens?, firstLine} | hex{offset, bytes, labels} | table{columns, rows} | tree{nodes} | fields{pairs} | message{tone, text}`.
  - У любого блока необязательный `range {offset, length}` для подсветки в hex.
  - `MAX_WINDOW_BLOCKS = 500`, `MAX_BLOCK_BYTES = 256 * 1024`.
  - `matchViewers(file: {name: string; size: number; head: Uint8Array}, contributions: ViewerContribution[]): ViewerChoice[]` — по `extensions`, `signatures` (байты с позиции 0), `mime`; сортировка по `priority` по убыванию, затем по `id`; `maxBytes` исключает.

- [ ] **Шаг 1:** Тесты.
  - Сообщение сверх лимита и неизвестный `method` отвергаются.
  - Блок `hex` с `bytes` больше `MAX_BLOCK_BYTES` отвергается.
  - `matchViewers` для `a.rs` выбирает просмотрщик с `extensions:["rs"]`.
  - Для ELF (`7f 45 4c 46` в `head`) выбирает просмотрщик с `signatures:["7f454c46"]`.
  - Два подходящих идут по `priority` 20 → 10.
  - `maxBytes: 1000` при `size: 1001` → исключён.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные, `npm run check`.
- [ ] **Шаг 5:** Коммит.

### Задача 4 (S35): Хост процессов расширений

**Files:**
- Create: `src/adapters/bb/extension-host.ts`, `src/adapters/bb/extension-process.ts`
- Create: `tests/fixtures/extensions/` — маленькие Node-расширения для тестов: `echo`, `hang`, `ignore-cancel`, `crash`, `noisy-stdout`, `api-2`
- Modify: `src/core/errors.ts` — код `extension_failed` с причинами `["timeout", "crashed", "incompatible", "modified", "protocol_error", "disabled"]`; `src/ui/archive-text.ts` и его тест — тексты новых пар
- Test: `src/adapters/bb/extension-host.test.ts`

**Interfaces:**
- Consumes: задачи 1–3.
- Produces:
  - `createExtensionHost(deps: { spawn: SpawnFn; clock: Clock; nodePath: string; limits: HostLimits }): ExtensionHost`.
  - `ExtensionHost.call(ref: {id: string; version: string; dir: string; manifest: ExtensionManifest}, method: string, params: unknown, signal: AbortSignal, opts?: {onData?(chunk: Uint8Array): void; serve?: HostServe}): Promise<unknown>`.
  - `ExtensionHost.state(id, version): ExtensionProcessState`, где `ExtensionProcessState = "stopped" | "starting" | "ready" | "crashed" | "incompatible"`.
  - `ExtensionHost.drain(id, version): Promise<void>` — не принимает новых запросов, ждёт текущие, останавливает процесс.
  - `ExtensionHost.journal(id): JournalLine[]`.
  - `HostLimits {requestMs, cancelGraceMs, idleMs, restartBackoffMs: number[], crashThreshold, journalBytes}`.
  - `HostServe` — обработчик обратных запросов `host.read`/`host.secret`.

- [ ] **Шаг 1:** Тесты с фикстурами, `clock` поддельный.
  - `echo` отвечает.
  - `hang` → через `requestMs` отправлен `cancel`, ответа нет → через `cancelGraceMs` процесс убит, ошибка `extension_failed/timeout` у всех его текущих запросов, у запроса к другому расширению — успех.
  - `crash` → `extension_failed/crashed`; после `crashThreshold` подряд — состояние `crashed`, новые вызовы отказывают без запуска.
  - `noisy-stdout` остаётся готов после вывода в stdout. Мусор и сверхлимит в fd 3 останавливают процесс с `extension_failed/protocol_error` (фокус ревью 1).
  - `api-2` → `incompatible`, процесс остановлен после рукопожатия.
  - Простой `idleMs` → процесс остановлен.
  - stdout и stderr разделены метками в журнале и вместе обрезаются до `journalBytes`.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные.
  - `entry.kind === "node"` запускается как `spawn(nodePath, [main])`; `native` — `spawn(pickBinary(...))`.
  - Окружение процесса — пустое, кроме `PATH` и `HOME` (секреты окружения Commander не передаются).
- [ ] **Шаг 5:** `npm run check`, коммит.

### Задача 5 (S36): Хранилище и установщик пакетов

**Files:**
- Create: `src/adapters/bb/extension-store.ts`, `src/adapters/bb/extension-install.ts`, `src/adapters/bb/extension-rpc.ts`
- Modify: `src/adapters/bb/migrations.ts` (таблица `extensions`: id, version, dir, source, sha256_manifest, state, installed_at, active), `server.ts`, `src/core/wire/rpc.ts` (контракт RPC менеджера, только владелец)
- Test: `extension-store.test.ts`, `extension-install.test.ts`, `extension-rpc.test.ts`

**Interfaces:**
- Consumes: задачи 2, 4.
- Produces:
  - `ExtensionStore.install(source: {kind:"dir"; path} | {kind:"archive"; path} | {kind:"git"; url; ref}, signal): Promise<InstalledExtension>`.
  - Методы `enable(id)`, `disable(id)`, `remove(id)`, `update(id, source)`, `rollback(id)`, `list(): InstalledExtension[]`, `verify(id): "ok" | "modified"`, `active(id): InstalledExtension | null`.
  - RPC: `extension_list`, `extension_install`, `extension_enable`, `extension_disable`, `extension_remove`, `extension_update`, `extension_rollback`, `extension_confirm_modified`, `extension_journal` — все через `ownerOnly`.

- [ ] **Шаг 1:** Тесты.
  - Установка из каталога и из `.tgz`.
  - Пакет с `../x`, с абсолютным путём, с symlink наружу → отказ, на диске ничего не осталось.
  - Число файлов > 10 000 или объём > 256 МиБ → отказ (лимиты по умолчанию — решение координатора, константы в коде).
  - Git: bare-репозиторий `file://` в tmp, ref — тег → установлено, SHA-256 записан.
  - Правка файла пакета после установки → `verify` = `modified`, вызов через хост отказывает `extension_failed/modified` до `extension_confirm_modified`.
  - Повтор `id` или `kind` провайдера у другого расширения → отказ, существующее не тронуто (фокус ревью 4).
  - Обновление при открытом просмотре: старая версия держит процесс до `drain`, новый вызов идёт в новую; `rollback` возвращает старую (фокус ревью 3).
  - RPC от агента → отказ `ownerOnly`.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные. Распаковка архива — только после проверки списка записей; git — `git clone --depth 1 --branch <ref>` в tmp, затем те же проверки, что для каталога.
- [ ] **Шаг 5:** `npm run check`, коммит.

### Задача 6 (S37): Просмотрщики в Commander и у агента

**Files:**
- Create: `src/core/extension/viewer-session.ts` (окно документа, кеш окон с лимитом), `src/ui/extension-document.tsx`, `src/ui/open-with.tsx`
- Modify: `src/core/preview.ts` (выбор: расширение или встроенный), `src/ui/viewer.tsx`, `src/adapters/bb/agent-tools.ts` (`commander_read` получает необязательный `viewer`; новый инструмент только на чтение `commander_extensions` — список, версии, состояние, без действий), `src/adapters/bb/rpc-handlers.ts` (`viewer_open`, `viewer_window`, `viewer_close`)
- Test: `viewer-session.test.ts`, `extension-document.test.tsx`, `agent-tools` тест, `tests/extension-viewer.e2e.test.ts` с фикстурой-просмотрщиком

**Interfaces:**
- Consumes: задачи 3–5; провайдеры Commander для `host.read`.
- Produces:
  - `openViewer(input: {endpoint, path, viewerId?}, audience: Audience, signal): Promise<{docId; total?: number; window: ViewerBlock[]}>`.
  - `viewerWindow(docId, from, count)`, `closeViewer(docId)`.
  - `host.read` проверяет право `read` и границы файла; объём учитывается через существующую оценку (estimate).

- [ ] **Шаг 1:** Тесты.
  - Фикстура-просмотрщик для `*.fx` возвращает блок `fields`.
  - UI рисует `text` с номерами строк, `hex` с подписью диапазона, `table`, `tree`, `fields`, `message`.
  - Строка `<script>` в тексте документа выводится как текст.
  - «Открыть с помощью» показывает два подходящих в порядке `priority` и встроенный просмотр последним.
  - Документ на 1 000 000 строк: окна по `MAX_WINDOW_BLOCKS`, в памяти не больше N окон (N — константа задачи) (фокус ревью 2).
  - Агент без `read` на endpoint → отказ, процесс расширения не запускался (фокус ревью 5).
  - Агент с `read` получает документ как текст: пары «поле: значение», таблица строками.
  - `commander_extensions` возвращает id, версию и состояние трёх установленных фикстур; инструментов установки и включения у агента нет.
  - Просмотр на SFTP-моке читает куски через провайдера, а не путь на диске.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные. UI проверить в браузере на ноутбуке и большом мониторе (скриншоты в отчёт).
- [ ] **Шаг 5:** `npm run check`, коммит.

### Задача 7 (S38): Провайдер-расширение только на чтение

**Files:**
- Modify: `src/core/connection-profile.ts`
  - `NetworkProtocol` становится строкой, которая проверяется по реестру;
  - `secretRefFor` и `parseSecretRef` принимают любой зарегистрированный вид;
  - общие сетевые поля (host, port, TLS, закреплённый сертификат, согласие) — как сейчас, сверх них — поля из `profileSchema`.
- Modify: `src/core/wire/rpc.ts`, `src/adapters/bb/protocol-registry.ts`, `src/adapters/bb/migrations.ts` (если нужен CHECK), `src/ui/profile-form.tsx` (поля из `profileSchema`)
- Create: `src/adapters/bb/extension-provider.ts` — `ProtocolEntry` поверх хоста расширений
- Modify: `src/adapters/bb/testing/provider-conformance.ts` — подмножество «только чтение» на подготовленных данных (опция `readOnlyFixture`)
- Test: `extension-provider.test.ts`, тест реестра и профилей, conformance на фикстуре-провайдере

**Interfaces:**
- Consumes: задачи 4, 5; `ProtocolEntry`, `createProtocolRegistry`, `ConnectionProfile`.
- Produces:
  - `extensionProtocolEntry(ext: InstalledExtension, contribution: ProviderContribution, host: ExtensionHost): ProtocolEntry`.
  - Матрица возможностей: запись, удаление и переименование — `no`; чтение со смещением — по пробе.
  - `profileSchema` в manifest — JSON-описание полей (string/number/boolean/secret), которое переводится в zod в core.

- [ ] **Шаг 1:** Тесты.
  - Существующие профили s3, webdav, smb и ftp читаются без изменений (миграция).
  - Профиль вида `fixture-ro` из расширения сохраняется, его секрет уходит только этому расширению.
  - Секрет не выдаётся другому расширению, даже если оно вызовет `host.secret` с чужим handle.
  - Отключённое расширение → профили его вида показываются «расширение отключено», операции отказывают `extension_failed/disabled`.
  - Conformance «только чтение» зелёный на фикстуре.
  - Попытка записи через планировщик → отказ по матрице до запроса.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные; стенды s3, webdav, smb, ftp — без регрессий.
- [ ] **Шаг 5:** `npm run check`, коммит.

### Задача 8 (S39): SDK для TypeScript

**Files:**
- Create: `extensions/sdk/` — отдельный пакет `@makosh/commander-extension-sdk` (private; ссылка из примеров по пути), `src/index.ts`, `src/stdio.ts`, `src/conformance-cli.ts`
- Modify: `tests/architecture.test.ts` — `src/**` не импортирует `extensions/**`
- Test: `extensions/sdk/src/*.test.ts`

**Interfaces:**
- Consumes: схемы задач 2–3. SDK копирует их или собирается из общего файла — решает исполнитель, без импорта `src/adapters`.
- Produces:
  - `defineExtension({ viewers?: Record<string, ViewerImpl>, providers?: Record<string, ProviderImpl> }): void` — запускает цикл stdio.
  - `ViewerImpl.open(file: FileHandle): Promise<ViewerDoc>`.
  - `FileHandle.read(offset, length)`.
  - `ProviderImpl {probe, list, stat, read}`.
  - CLI `commander-ext conformance <dir>` — подмножество «только чтение» против провайдера пакета.

- [ ] **Шаг 1:** Тесты.
  - Расширение на SDK проходит рукопожатие с хостом из задачи 4.
  - `console.log` внутри расширения не ломает протокол: Commander записывает его в журнал с источником stdout.
  - Исключение в `open` → ответ с ошибкой, процесс жив.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные.
- [ ] **Шаг 5:** Коммит.

### Задача 9 (S40): Три примера отдельными пакетами

**Files:**
- Create: `extensions/source-viewer/` (TS на SDK: подсветка, номера строк), `extensions/binary-viewer/` (Rust: ELF, Mach-O, PE — заголовки, секции, символы; SQLite — таблицы и схема; hex с диапазонами), `extensions/git-provider/` (TS на SDK: дерево коммита только на чтение через `git` хоста)
- Create: `extensions/binary-viewer/scripts/build.sh` — воспроизводимая сборка под `darwin-arm64`, `SHA256SUMS`
- Modify: `THIRD_PARTY_NOTICES.md`
- Test: тесты каждого пакета; `tests/extension-examples.e2e.test.ts` — установка трёх пакетов через `ExtensionStore` из каталога и `.tgz`

**Interfaces:**
- Consumes: задачи 5–8.
- Produces: три собранных пакета с `commander-extension.json`; id `makosh.source-viewer`, `makosh.binary-viewer`, `makosh.git-provider`; вид провайдера `git-ro`.

- [ ] **Шаг 1:** Тесты.
  - `source-viewer` на `a.rs` выдаёт блок `text` с `lang:"rust"` и токенами.
  - `binary-viewer` на тестовом ELF из fixtures выдаёт дерево с узлом секции `.text` и `range`, совпадающим с заголовком секции; на SQLite-фикстуре — таблицу с именами таблиц; на файле 5 ГиБ (разреженный) читает не больше заданного объёма.
  - `git-provider` проходит `commander-ext conformance` на тестовом репозитории с известными файлами.
  - Ядро не импортирует `extensions/**`.
- [ ] **Шаг 2–4:** Красные → реализация → зелёные; две независимые сборки Rust дают одинаковый SHA-256.
- [ ] **Шаг 5:** Коммит.

### Задача 10 (S41): Дизайн экрана менеджера (`/pd`)

**Files:**
- Create: `docs/design/stage-3/` — артборды
  - страница «Расширения»: список, карточка, журнал;
  - установка из каталога, архива и git;
  - подтверждение изменённого пакета;
  - «Открыть с помощью»;
  - документ просмотрщика: текст, hex с подсветкой диапазона, дерево и таблица.

- [ ] **Шаг 1:** Один проход `product-design` по токенам BB и экранам 2b.
- [ ] **Шаг 2:** Владелец утверждает артборды.
- [ ] **Шаг 3:** Коммит.

### Задача 11 (S42): Страница менеджера расширений

**Files:**
- Create: `src/ui/extensions.tsx`, `src/ui/extensions.css`, `src/ui/extension-actions.ts`
- Modify: `src/ui/workspace.tsx` (вход рядом с «Подключениями»), `src/ui/strings.ts`, `docs/security.md` (граница доверия и `ownerOnly`, §11.5), `PLUGIN_OVERVIEW.md`, `package.json` `bb.description`, `marketplace.json`
- Test: `extensions.test.tsx`

**Interfaces:**
- Consumes: RPC задачи 5, артборды задачи 10.

- [ ] **Шаг 1:** Тесты.
  - Список показывает источник, версию, права с пометкой «доверенное: Commander не ограничивает его код», совместимость, состояние, журнал.
  - Все действия вызывают свои RPC.
  - `modified` требует явного подтверждения.
  - `incompatible` показывает причину и не предлагает «Включить».
- [ ] **Шаг 2–4:** Красные → реализация → зелёные. Проверка в браузере по артбордам на ноутбуке и большом мониторе, клавиатура и фокус.
- [ ] **Шаг 5:** `check-manifests`, `npm run check`, коммит.

### Задача 12 (S43): Приёмка и релиз этапа 3

**Files:**
- Create: `docs/stage-3-acceptance.md`, `docs/extensions/protocol.md`, `docs/extensions/manifest.md`, `docs/extensions/how-to.md`

- [ ] **Шаг 1:** Проверки §8 на живом стенде-BB (отдельный dataDir, рабочий BB не трогать). Каждая строка таблицы — «вживую | на моке | не проверено» со ссылкой:
  - установка трёх примеров;
  - несовместимый API;
  - отключение и удаление;
  - обновление посреди задания;
  - откат;
  - зависание и падение;
  - `modified`;
  - отказ на `..`, абсолютном пути и symlink;
  - conformance git-провайдера;
  - агент открывает бинарник.
- [ ] **Шаг 2:** Документация протокола, manifest и «как написать расширение» с примерами.
- [ ] **Шаг 3:** Релизная проверка: `npm run check` ×3, `npm run build`, `check-build-output --release`, `check-manifests`, изолированная копия, **`npm ci --omit=dev && bb plugin build` на чистой копии**.
- [ ] **Шаг 4:** Слияние в `main`, push, тег `commander/v0.3.0`, установка в рабочий BB — каждое по «да» владельца.

## Порядок

- 1 → 2 → 3 последовательно (общие схемы).
- 4 после 3.
- 10 (дизайн) — параллельно с 2–4.
- 5 после 4.
- 6 и 7 после 5. Оба правят `rpc.ts` — сливаются последовательно, 6 → 7.
- 8 после 4, параллельно с 5–7.
- 9 после 6, 7, 8.
- 11 после 5 и 10.
- 12 последней.
