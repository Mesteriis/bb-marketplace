# BB Commander — этап 2b: план реализации

> **Для исполнителей.** Каждая задача — срез. Перед запуском координатор
> (`thr_mn6uyba78h`) пишет по ней `docs/slices/S<n>-*.md` с тестами-литералами
> и раздаёт дешёвому исполнителю в его worktree от ветки этапа
> `feature/commander-stage-2b`; ревью — astra + opus; слияние `--no-ff` в ветку
> этапа делает тред Commander `thr_ba4dpyzux4`. Шаги — чекбоксы `- [ ]`.
> Процесс исполнителя: superpowers:test-driven-development.

**Цель:** закрыть хвосты 2a и подключить провайдеры BB-хосты, S3-совместимые,
WebDAV, SMB и FTP/FTPS — каждый со своей матрицей возможностей, принятой
вживую на Docker-стенде; плюс одна проверка на реальном хранилище владельца
(S3 или NAS).

**Архитектура:** каждый протокол — `FileProvider` (`src/core/provider.ts`) за
адаптером `src/adapters/bb/<proto>-provider.ts`. Планы, очередь, сверка, права
и UI этапов 1–2a остаются, но ядро сначала учится трём вещам, которых у него
нет (задача 6): проверять `capabilities` при плане и в раннере, записывать
без temp+rename (multipart S3) со сверкой после рестарта и сравнивать версии
по ETag и при грубом времени. Профили подключений живут в Commander (SQLite),
секреты — ссылкой в `makosh-credential-vault`.

**Стек:** TypeScript, zod 4, React, BB Plugin SDK 0.6.132 / BB 0.50.1,
better-sqlite3 (тесты), Rust-helper ADR 0002; библиотеки протоколов — по ADR
0003 (задача 4).

**Спецификация:** [`docs/stage-2-design.md`](../stage-2-design.md), раздел
«Этап 2b» (утверждён 2026-11-27); решения владельца 2026-11-28 — ниже;
открытые пункты [`stage-2a.md`](stage-2a.md#открытые-пункты) и
[`stage-2a-acceptance.md`](../stage-2a-acceptance.md).

## Решения владельца (2026-11-28)

| Вопрос | Решение |
|---|---|
| SMB | **решено ADR 0003**: крейт `smb` в отдельном бинаре `commander-smb-helper`; `mount_smbfs` и JS-библиотеки отклонены |
| Хвосты 2a | **волна 0 этапа 2b** — до провайдеров |
| Живая приёмка | **Docker** (MinIO, WebDAV, Samba, vsftpd) **+ одна проверка на реальном хранилище** владельца (S3 или NAS) с тестовыми данными, по его «да» |
| Дизайн новых экранов | **один проход `/pd`** параллельно с волной 0 |

## Общие ограничения

Все ограничения [`stage-2a.md`](stage-2a.md#общие-ограничения) действуют
дальше. Добавляются:

- Порядок провайдеров: BB-хосты → S3 → WebDAV → SMB → FTP/FTPS.
- Профили S3/WebDAV/SMB/FTP — в Commander; секрет — ссылкой в
  `makosh-credential-vault`. Значение секрета не попадает в публичные
  RPC-ответы Commander, ошибки, логи, задания, SQLite Commander и ответы
  агенту; единственный канал значения — приватный ответ Vault `get` его
  потребителю (сервер Commander или helper — по ADR 0003). Где значение
  впервые открыто (сервер Commander или helper) — решает ADR 0003; если сервер,
  `docs/security.md` переписывается в той же задаче. SFTP по-прежнему: секрет
  только внутри helper Remote Hub.
- Смена адресата профиля (host, port, бакет, share, корень) — новый адресат:
  прежний секрет не отправляется, пока владелец не введёт его заново; гранты
  агентов на профиль отзываются, включая действие старого гранта `endpoint: "*"`
  на этот профиль (до нового разрешения владельца); подтверждённые планы на
  него не запускаются.
- TLS проверяется всегда; самоподписанный сертификат — только закреплённым
  отпечатком SHA-256, подтверждённым владельцем. Проверка отпечатка — до
  отправки любых учётных данных. Отключить проверку нельзя. Отпечаток меняет
  только владелец.
- Перенаправления не переносят учётные данные: HTTP-редирект на другой
  host, другой порт или с HTTPS на HTTP — отказ до передачи учётных данных; DFS-referral SMB на чужой сервер — отказ; `PASV`/`EPSV` FTP с чужим
  адресом — отказ, 0 подключений к нему (провайдер не вызывает
  `enterPassiveModeIPv4` принудительно, не переопределяет `prepareTransfer` и не
  включает `allowSeparateTransferHost`).
- FTP без шифрования — только с `plaintextConsent: true`; запись без атомарного
  «создать, если нет» (окно проверки) — только с `checkWindowConsent: true`;
  SMB `encryption: "preferred"` — только с `encryptionConsent: true`. Все три
  флажка ставит владелец в профиле; RPC от имени агента их не меняют (тест в
  задаче 5). Без подтверждённой пробой возможности или флажка запись не
  объявляется (`unsupported/capability_write`). Решения владельца 2026-11-28 —
  [ADR 0003](../adr/0003-stage-2b-providers.md).
- Возможность объявляется, только если протокол даёт её атомарно или с
  документированным окном проверки; раннер и планировщик отказывают по
  отсутствующей возможности (задача 6).
- Каждый провайдер проходит общий набор проверок (задача 6) на своём
  Docker-стенде; «готов по моку» не считается.
- Стенды — Docker на этой машине, `127.0.0.1`, без монтирования каталогов
  хоста; удаляются после прогона.
- Правки вне `plugins/commander` (CI в `.github/workflows`) — отдельные пункты
  треда `repo:`; Remote Hub и Credential Vault — их треды; релиз чужого
  плагина — push и `bb plugin update` только с «да» владельца.

## Что проверить на ревью

Случаи, которых дизайн прямо не называет; тесты закреплены за задачами:

1. Запись без temp+rename (multipart S3): рестарт после потери ответа на
   `CompleteMultipartUpload` — сверка по SHA-256 содержимого; без
   доказательства `unknown`, повторной публикации нет (задачи 6, 9).
2. Версию цели доказать нельзя (нет ETag, нет точного времени) — ни
   `expect`, ни перезапись не проходят без явного выбора владельца; после
   рестарта `unknown` (задачи 6, 10, 12).
3. Время цели после копии: сохраняется (`x-amz-meta-*`, `MFMT`, WebDAV
   `PROPPATCH`) или честно отсутствует — «копия → sync» даёт `equal` при
   доказанном равенстве, иначе `unknown`; «цель новее» и перезаписей — ноль
   (задачи 6, 9–12).
4. S3 без каталогов: `x` и `x/y`; ключи `a//b`, `.`, `..`, не представимые
   путём (один `other` на непредставимый префикс); листинг > 1000 ключей с курсором
   при параллельной записи (задача 9).
5. Смена адресата профиля с прежним секретом и грантами (задача 5).
6. Неверный TLS-отпечаток — отказ до учётных данных; FTPS — защищён и канал
   данных (`PROT P`) (задачи 6, 12).
7. Редиректы, DFS-referral, `PASV`/`EPSV` с чужим адресом — отказ, 0 подключений к нему (задачи 9–12).
8. Имена не в UTF-8 на FTP — байты не теряются; на SMB — имя с одиночным суррогатом UTF-16 не теряет единиц («surrogate-exact») (задачи 11, 12).
9. Обрыв записи на каждом протоколе — `outcome_unknown`, повтор даёт одну
   копию, temp и незавершённые загрузки убраны (задачи 9–12).

---

## Волна 0 — хвосты 2a

### Задача 1 (S20): Тестовый драйвер SQLite

На свежем `npm ci` готовая сборка `better-sqlite3@12.11.1` падает на Node
24.20 (`Statement::~Statement`, SIGABRT при сборке мусора) в 3 тестовых файлах.

**Files:** Modify `package.json`, `package-lock.json`. CI — пункт `repo:`.

- [ ] Воспроизвести на чистой копии (`git archive` + `npm ci --cache $TMPDIR/…`): SIGABRT в `job-store-sqlite.test.ts`
- [ ] Исправить одним из: версия `better-sqlite3` с исправлением; сборка из исходника в `postinstall`; `engines.node` — выбор и причина в коммите
- [ ] Чистая копия: `npm run check` ×3 зелёный
- [ ] commit; пункт `repo:` — CI-шаг Commander на чистой установке
  - Для этого пункта `repo:`: в `better-sqlite3` 13 есть `binding.gyp`, и `npm ci`
    неявно запускает `node-gyp rebuild`. Сам модуль при этом не собирается, но
    для шага нужны python и node-gyp. На CI нужно либо поставить их, либо
    запускать `npm ci --ignore-scripts`: готовые бинарники уже лежат в пакете.

### Задача 2 (S21): Воспроизводимая сборка helper

**Files:** Create `helper/rust-toolchain.toml`, `scripts/build-helper.sh`;
Modify `helper/.cargo/config.toml`, `bin/SHA256SUMS`. CI — пункт `repo:`.

**Produces:** `scripts/build-helper.sh` — единственный способ собрать
`bin/commander-archive-helper`: точная версия rustc и target
`aarch64-apple-darwin`, `--remap-path-prefix` для исходников, registry и
target-dir, `SOURCE_DATE_EPOCH`, фиксированный `target-dir`, `--locked`.

- [ ] Скрипт-тест: две сборки в разных каталогах и под разными `$HOME` → одинаковый SHA-256
- [ ] Пересобранный бинарь → новый `bin/SHA256SUMS`; `check-build-output --release` зелёный
- [ ] commit; пункт `repo:` — CI: пересборка равна `bin/SHA256SUMS`

Отдельной спецификации S21 в базовой ветке нет. Тред Commander согласовал
создание `helper/.cargo/config.toml`, обновление поставляемого бинарника,
добавление `scripts/test-build-helper.sh` и перевод существующей команды
`npm run build:helper` на `scripts/build-helper.sh`.

Сборка выполняется на macOS arm64 через rustup и Node.js с установленными
Apple Command Line Tools. Линкер LLD берётся из закреплённого toolchain.
Для побайтовой сверки нужен SDK macOS 26.5, использованный для релизного
бинарника. SDK можно выбрать через `SDKROOT`.
Команда обновляет бинарник и сумму. Для проверки запускайте
`bash scripts/test-build-helper.sh` из каталога плагина. Скрипт собирает
две чистые копии с разными путями исходников, HOME и Cargo registry и
сверяет обе суммы с версией в Git.

### Задача 3 (S22): Скорость чтения SFTP

Живой прогон 2a: 1 ГиБ local → SFTP 49,2 с, SFTP → local 134,7 с (2,7×).
Цель: чтение ≤ 2× записи на том же стенде.

**Files:** Modify `src/adapters/bb/sftp-provider.ts`, `src/core/job-runner.ts`
(только окно чтения), `docs/stage-2a-acceptance.md`.

Шлюз: если узкое место в Remote Hub (`hub_sftp_op read`), правка идёт в треде
`remote-hub` (`thr_8uce6fi5qg`); Commander ждёт её релиза — push и
`bb plugin update makosh-remote-hub` только с «да» владельца.

- [ ] Профиль 1 ГиБ: доли RPC, base64, записи на диск — в acceptance-документ
- [ ] Test `runner keeps at most 4 reads in flight per item and writes in offset order`
- [ ] Test `after cancel: 0 new reads and 0 writes; late read responses are dropped; temp removed`
- [ ] Живой замер 1 ГиБ в обе стороны (Docker sshd; `known_hosts` — после «открой секреты» владельца), SHA-256 совпадает; строка в таблицу
- [ ] commit

### Задача 3b (S14b): Создание архивов и доступ к ним

Продолжение S14 (`docs/slices/S14-archives.md`, часть «pack»), исполнитель
S14 `thr_c6npqvkrkw`. Начинается после задачи 2; правки `job-runner.ts`
сливаются после задачи 3.

**Files:** Modify `src/core/planner.ts`, `src/core/job-runner.ts`,
`src/adapters/bb/archive-writer.ts`, `src/adapters/bb/agent-tools.ts`,
`src/adapters/bb/cli.ts`, `src/adapters/bb/rpc-handlers.ts`,
`src/ui/queue.tsx`, `src/ui/pane.tsx`.

**Produces:** план `pack` (source `read`, target `write`; temp + rename с
`expectTarget`); агентский вид заданий отдаёт элементам только `code/reason`
без имён; CLI `bb makosh-commander pack|extract`.

- [ ] Test `CLI pack a.txt "abc", b.bin 1 MiB of 0x00, c/ä.txt "" → extract → same 3 names, sizes and SHA-256 ba7816bf…, 30e14955…, e3b0c442…`
- [ ] Test `pack target appeared between plan and commit → conflict target_changed, nothing replaced`
- [ ] Test `agent with read on source and write on target can plan pack; without write → forbidden; extract without write on target → forbidden; refusal text has no path`
- [ ] Test `queue card with 5000 refused items shows 50 lines and «ещё 4950»`
- [ ] Test `special_file entry in archive → unsupported/special_file`
- [ ] Обновить `bb.description`, `PLUGIN_OVERVIEW.md`, `marketplace.json`; `check-manifests`
- [ ] commit

### Задача 3c: Удаление вложенного дерева встаёт на `source_changed` (сделано и принято 2026-11-29, cc9ab591)

Найдено в S26 на живом стенде (Mac и Linux-хост): план `delete` вложенного дерева останавливался на `source_changed` у каталога,
у которого задание само только что удалило потомка — раннер сверял время каталога из плана. Решение — ADR 0003 §11 (вариант A:
вид каталога плюс атомарный отказ провайдера на непустом; идентичности узла в модели нет).

- [x] Воспроизведение на `LocalProvider` через сервер Commander: `tests/delete-tree.test.ts` (`d/e/f.txt` → конфликт на `d/e`)
- [x] Test `delete plan of d/e/f.txt → done, d gone, no conflict`
- [x] Test `a child of d added by someone else between plan and run → the planned children go, conflict source_changed on d, the new file stays`
- [x] Tests `d replaced by a file → conflict`; `d made again empty → removed`; `d made again with a file → conflict, the file stays`
- [x] Tests move: the tree moves without a conflict; a foreign child stops the move at `d` before the copy (`tests/delete-tree.test.ts`)
  and right before the source removal (`src/core/delete-tree.test.ts`, FakeProvider)
- [x] Правило в `proof.ts` (`stillTheDirectoryToRemove`), отказ на непустом → конфликт в `removeSource`; случай набора проверок
  «a directory emptied by removing its child is removed with its current fingerprint» (кроме WebDAV: `removesDirectories: false`)
- [x] commit

Правки по ревью, круг 1:

- [x] Явная причина `is_a_directory/not_empty` у каждого провайдера (local `ENOTEMPTY`, SFTP — `not_empty` Remote Hub, FTP —
  `550` без отказа доступа и непустой каталог, SMB `STATUS_DIRECTORY_NOT_EMPTY`, S3 — объекты под префиксом, FakeProvider);
  раннер поднимает конфликт только по ней, без повторного `list`. Tests: гонка «опустел после отказа» → конфликт;
  `unsupported/capability_remove` и `permission_denied` на непустом → исходная ошибка; случай набора проверок требует причину
- [x] sync с `includeDeletes`: дерево удаляется без ложного конфликта; чужой файл → конфликт, файл цел
  (`src/core/sync.test.ts`, `tests/delete-tree.test.ts`)
- [x] S3: после удаления маркера префикс перечитывается: объекты есть → `not_empty`, перечитать не удалось → `outcome_unknown`
- [x] SMB helper: ошибка или потеря ответа `CLOSE` после пометки на удаление → `outcome_unknown` (`remove_outcome`); helper пересобран
- [x] ADR 0003 §11: таблица отказов по провайдерам, S3 не атомарен, sync, move сверяет текущий отпечаток

Круг 2: FTP распознаёт запрет в тексте `550` до перечитывания (`Operation not permitted` больше не `not_empty`); `not_empty` —
по тексту `not empty` или по непустому каталогу после ответа. Tests: ответы vsftpd, proftpd, pure-ftpd.

Круг 3: перед разбором текста `550` вырезается отправленный путь (имя `access` или `not empty` не читается как причина);
`not empty` проверяется раньше запретных слов.

Круг 4: вырезается только эхо пути в начале ответа (`550 <путь>: …`); причина сервера после него не трогается.

## Волна 0 — основа провайдеров

### Задача 4 (S23): Аудит протоколов и ADR 0003

**Files:** Create `docs/adr/0003-stage-2b-providers.md`,
`research/providers.md`; Modify `docs/security.md`.

Решает, с доказательствами (код, лицензия, версия, сопровождение, запущено на
стенде или нет):

- Credential Vault: сервер плагина читает свою запись (`get` → `{secret:
  string|null}`, `ref` задаёт вызывающий) — кто создаёт `ref`, где значение
  впервые открыто (сервер Commander или helper), путь ввода секрета владельцем
  (RPC без логов), отказ при недоступном Vault; правка `security.md`;
- библиотеки: S3 (SigV4, multipart, условная запись `If-None-Match`/`If-Match`,
  `x-amz-meta-*`), WebDAV (MOVE `Overwrite: F`, `If` с ETag, `PROPPATCH`
  времени), FTP/FTPS (явный/неявный TLS, `PROT P`, `MLSD`/`MDTM`/`MFMT`),
  SMB2/3 (подпись, шифрование SMB3, DFS) — три пути SMB из решения владельца;
- матрица возможностей каждого протокола и окна проверки `expect`/`expectTarget`;
- контракт записи S3 без temp (`uploadId` в чекпоинте, abort при сверке);
- как S3-ключи `x` и `x/`, `a//b`, `.`, `..` отображаются в `ResourcePath`;
- где хранится TLS-отпечаток;
- работает ли `host:<id>` на втором BB-хосте и что для этого нужно от SDK.

- [ ] Каждый кандидат запущен на Docker-стенде (минимальный list/read/write) или помечен «не запускался»
- [ ] ADR 0003 «принят» с матрицей; правки `security.md`; ревью astra + opus до кода задач 5–12
- [ ] commit

### Задача 5 (S24): Профили подключений

После задачи 4; UI — после макетов задачи 7.

**Files:** Create `src/core/connection-profile.ts`,
`src/adapters/bb/profile-store-sqlite.ts`, `src/adapters/bb/vault-client.ts`,
`src/ui/profiles.tsx`; Modify `src/core/model.ts` (`EndpointId` +=
`(s3|webdav|smb|ftp):<uuid>`), `src/adapters/bb/migrations.ts` (миграция 11
`connection_profiles`), `src/adapters/bb/endpoints.ts`,
`src/adapters/bb/agent-grants.ts`, `src/core/wire/rpc.ts`.

**Produces:**
- `ConnectionProfile` — strict zod, дискриминированный по `protocol`:
  общие `{ id: uuid; name; host; port; secretRef: string | null; target: string; createdAt }`
  (`target` — дайджест адресата: host, port, бакет/share/корень);
  `s3: { bucket; region; tls: "required"; tlsPin }`,
  `webdav: { root; tls: "required"; tlsPin }`,
  `smb: { share; signing: "required"; encryption: "required" | "preferred" }`,
  `ftp: { tls: "explicit" | "implicit" | "none"; tlsPin; plaintextConsent: boolean; checkWindowConsent: boolean }`;
  `s3` и `ftp` — `checkWindowConsent: boolean`, `smb` — `encryptionConsent: boolean`.
  Общие поля дополняются `username` (для S3 — `accessKeyId`) и `domain` (SMB);
  `tlsPin` — `{ sha256: hex64; certPem: string } | null` (только самоподписанный).
- `VaultClient` — интерфейс по ADR 0003, не раньше.
- RPC владельца `profile_list|create|update|remove|test`; агенту — только
  гранты по профилю.

- [ ] Test `profile json, SQLite row, errors and public RPC never contain "s3cr3t-fixture"`
- [ ] Test `ftp tls "none" without plaintextConsent → invalid; agent RPC cannot set plaintextConsent, checkWindowConsent or encryptionConsent`
- [ ] Test `smb profile without signing "required" → invalid; encryption "preferred" without encryptionConsent → invalid, with it → warning in profile view, like plaintext FTP`
- [ ] Test (test.each по host, port, bucket, share, root) `update of the target → secretRef cleared, agent grants revoked, confirmed plans on it refuse to run with changed_since_plan`
- [ ] Test `stage-1 and stage-2a job rows load after migration 11 (fixture DBs)`
- [ ] Test `removed profile → its endpoint disappears; queued jobs fail with not_found; grants revoked`
- [ ] Test `old grant endpoint "*" + bucket changed with same host/port → direct agent call forbidden, 0 network requests until owner grants again`
- [ ] Test `agent: cannot create or update profiles; commander_endpoints without grant does not list it; direct tool call with known endpoint UUID → forbidden and 0 network requests; replies carry no host, secretRef or tlsPin`
**Решения ADR 0003 (приняты).** Таблица `credential_deletions(ref, created_at)` в
миграции 11; `ref` — `cmdr:v1:<protocol>:<profileUuid>:<generation>`, новое поколение
при смене секрета и адресата; RPC владельца `profile_set_secret` (секрета нет в
`profile_create|update`); `profile_test` — единственный путь пробной записи и
вызывается только владельцем (метка пробы и путь — до запроса, убирается только
свой объект); результат пробы хранится в профиле с дайджестом адресата, `Server`/ETag
и датой, действует при совпадении дайджеста и `Server`.

- [ ] Test `profile_test from an agent or from endpoint preparation → 0 writes; owner profile_test records the probe key and owner before the first request`
- [ ] Test `restart between profile row deletion and Vault remove → remove repeated from credential_deletions; the new generation's secret is intact`
- [ ] Test `new secret generation gets a new ref; delayed removal of the old ref never touches the new one`
- [ ] Test `probe result stored with target digest, Server/ETag and date; stale probe (changed Server, ETag or target) always drops atomicReplace until a new owner profile_test; window write is a separate capability: it needs a fresh probe that confirmed atomicity or the explicit checkWindowConsent, and is not granted by a stale probe alone`
- [ ] Test `fresh probe did NOT confirm atomicity and checkWindowConsent=false → unsupported/capability_write, 0 bytes written`
- [ ] Test `profile_set_secret value never appears in profile json, SQLite, errors, public RPC replies, Commander logs (synthetic "s3cr3t-fixture")`

- [x] UI по макету; снимки 1440/768 — `docs/design/stage-2b/impl/` (скрипт `scripts/profiles-shots.mjs`)
- [ ] commit

**Отклонения и решения при выполнении (S24).**

- У профиля FTP есть поле `root` (корень, `"/"` по умолчанию), как в утверждённом дизайне `form-ftp`; оно входит в дайджест адресата, смена корня — смена адресата. В списке полей выше его нет: решение треда Commander 2026-11-28. У S3 корня или префикса в дизайне нет.
- Причины `auth_failed/credential_unavailable` и `auth_failed/credential_missing` добавлены в `errors.ts` задачей 6; `VaultError` — это `CommanderError` с этими `reason`.
- `ProviderKind` в `model.ts` не менялся (только `EndpointId`): вид endpoint для владельца расширен протоколами в `EndpointView` (`wire/rpc.ts`).
- Кнопка «Матрица возможностей» из дизайна не сделана: у провайдеров ещё нет списка `capabilities`. Относится к задачам 9–12 (первый провайдер, у которого он появится) и к экрану `capabilities` дизайна.
- Очередные задания на профиле при смене адресата и при удалении не отменяются: они не запускаются сами, шлюз `profiles.gate` перед `revalidate` отдаёт `changed_since_plan` (новый адресат) или `not_found` (профиль удалён). Отменяются только работающие (`running`, `awaiting_decision`).
- Секрет `"s3cr3t-fixture"` проверен по профилю, строкам SQLite (все таблицы), ошибкам, ответам RPC, `kv` и журналу адаптера. Пишет ли сам BB тела RPC `profile_set_secret` в свои журналы — не проверено: метод проверки в `docs/slices/S24-profiles-notes.md`.

### Задача 6 (S25): Ядро под сетевые провайдеры и общий набор проверок

После задачи 4.

**Files:** Modify `src/core/model.ts` (`Fingerprint.version?: string` — ETag
или версия; `TimePrecision` += `"min"`), `src/core/provider.ts`
(`WriteSession.kind: "temp" | "direct"`; `direct` — `{ uploadId: string | null }` без
`tempPath`; `commitIntent.kind`, строка без `kind` читается как `"temp"`; необязательное `evidence`), `src/core/job-store.ts` (`commitIntent` для `direct`:
`{ kind: "direct"; target; uploadId; size; sha256 }` — без `tempFingerprint`;
старые чекпоинты с `tempFingerprint` читаются), `src/core/errors.ts`
(`ErrorReason` += `capability_<cap>` по `Capability`, пары с `unsupported`),
`src/core/planner.ts`, `src/core/job-runner.ts`,
`src/core/reconcile.ts`, `src/core/sync.ts`, `src/core/compare.ts`;
Create `src/adapters/bb/testing/provider-conformance.ts`,
`tests/stands/README.md`; Modify `vitest.config.ts` (проект `stand`, только с
`COMMANDER_STAND=<proto>`).

**Produces:**
- `requireCapability(provider, cap)` в планировщике и раннере: отсутствие →
  `unsupported` с `reason: "capability_<cap>"` при плане; если возможность
  пропала у уже стоящего задания (провайдер или профиль изменились) — элемент
  `failed` с той же парой до любой записи.
- Перемещение без `rename` = copy, затем удаление источника только после
  подтверждённой публикации цели и неизменного источника.
- Сравнение и синхронизация: пара «сомнительна», если время любой стороны
  `null` или точность `"unknown"`, либо 0 < |Δt| < окна точности худшей
  стороны (`"s"` — 1 с, `"min"` — 60 с); сомнительная пара → `unknown`, не
  перезапись. `equal` по времени — только при равных размерах и Δt = 0 после
  округления обеих сторон до худшей точности (так выглядит копия с
  сохранённым mtime); равный SHA-256 даёт `equal` всегда и имеет приоритет.
  Пары с |Δt| ≥ окна сравниваются как раньше.
- `runProviderConformance(name, make, opts: { caps; caseSensitive; tls: boolean })` —
  листинг постранично (≤ 1000, курсор), `stat` несуществующего → `null`,
  `read` с `expect` → `changed_since_plan`, эксклюзивный `openWrite`,
  `rename` с `expectTarget` и `"absent"`, удаление непустого каталога → отказ,
  Unicode/NFD и 255 байт, отмена: 0 новых запросов после отмены,
  отсутствующая возможность → `unsupported`; для провайдеров с TLS
  (`opts.tls: true`) — неверный отпечаток → `tls_rejected` до учётных данных
  (подменный сервер считает их получение). SFTP проверяет ключ хоста своими
  тестами этапа 1.

**Решения исполнителя S25 (согласованы с тредом Commander).**

- Возможность имеет три состояния: есть (`capabilities`), нет (ни там, ни там), выясняется при работе
  (`FileProvider.capabilitiesPending`). `requireCapability` и `capabilityState` — в `src/core/provider.ts`; ядро не
  ветвится по типу провайдера. План и раннер отказывают `unsupported/capability_*` до записи только при «нет»;
  «выясняется» пропускают, а провайдер сам отвечает `unsupported/capability_<cap>` на commit.
- Контракт «выясняется»: провайдер объявляет его, только если гарантирует атомарную замену либо отказ на commit без
  частичной записи; отката к неатомарной замене нет. Записан в комментарии к `Capability` (`model.ts`) и к
  `WriteSession.commit` (`provider.ts`); общий набор проверяет его случаем «замена атомарна или отказ».
- `SftpProvider`: `atomicReplace` «выясняется», пока канал не подтвердил posix-rename; затем «есть» (после удачной
  замены) или «нет» (отказ сервера, причина `capability_atomicReplace`); смена канала возвращает «выясняется».
- S3, WebDAV, FTP, SMB: состояние берётся из пробы профиля; до `profile_test` владельца — «нет», не «выясняется».
  «Выясняется» в 2b остаётся только у SFTP.
- Планировщик требует: copy/move — `read` источника и `write` цели (`mkdir` при каталогах, `remove` источника у move),
  mkdir — `mkdir`, rename — `rename`, delete — `remove`; замена существующей цели по политике `overwrite*` —
  `atomicReplace`. Перемещение без `rename` — копия, затем удаление источника.
- `openWrite(target, { tempName, size? })`: `size` — подсказка выбора PutObject/multipart. Необязательные методы
  `DirectWriteSession.evidence()` и `FileProvider.abortDirect(target, uploadId)` (сверка прямой записи после рестарта
  отменяет брошенную загрузку; публикации она не делает).
- `Entry.version?` добавлено рядом с `Fingerprint.version?`: без версии в листинге отпечаток цели не построить.
- Сравнение: `timeVerdict` (equal только после округления вниз до окна худшей точности) и `orderVerdict` (для пары,
  про которую уже известно, что она различается: округление не значит «то же время»); конфликт синхронизации
  `unknown` — новая причина в `SyncResult`.
- Цель с точностью времени `unknown` и без версии не доказана: `matchesTarget` отказывает (`target_changed` в
  раннере, `outcome_unknown` при рестарте).

- [ ] Test `plan rename on provider without "rename" → unsupported/capability_rename at plan time; the pair reaches the owner RPC and UI`
- [ ] Test `direct commitIntent {target, uploadId, size, sha256} is persisted before CompleteMultipartUpload: write → close SQLite → reopen → fields present; stage-2a checkpoint with tempFingerprint still loads`
- [ ] Test `replace on provider without "atomicReplace" → unsupported/capability_atomicReplace`
- [ ] Test `move without rename: target publish unconfirmed → source kept; source changed after copy → copy stays (target = the copy before the change), source intact byte for byte, item done with the note «Source changed; source retained» (contract 2a, the runner is not changed)`
- [ ] Test `direct write: restart after lost commit response → done only if target SHA-256 equals intent, else unknown, no second upload`
- [ ] Test `target without version and with precision "unknown": restart → unknown, no rewrite, no source removal (same size and time, other bytes)`
- [ ] Test `sync with precision "min": files 30 s apart → unknown, not newer; 90 s apart → newer`
- [ ] Test `capability removed after plan (provider recreated without rename) → item failed unsupported/capability_rename, nothing written`
- [ ] Test `stage-1/2a fingerprints without version load and compare as before`
- [ ] Test `commitIntent without kind loads as "temp"; stage-2a checkpoint with tempFingerprint loads; direct opening phase {target, uploadId} is written before the first part; full direct intent {target, uploadId|null, size, sha256, evidence?} before PutObject/Complete; each format survives close and reopen of SQLite`
- [ ] Test `core never calls a write probe; provider without a confirmed capability or checkWindowConsent → unsupported/capability_write at plan time`
- [ ] Test (подменный TLS-сервер для S3, WebDAV и FTPS) `pinned fingerprint differs → tls_rejected; the fake server's counters of received credentials and of received file content bytes are both 0 (separate counters)`
- [ ] Test: набор зелёный на `LocalProvider` и `SftpProvider` (Docker sshd); расхождения — отдельными пунктами
  - Сделано: зелёный на `LocalProvider` (реальные файлы) и на `SftpProvider` против мока Remote Hub.
  - **Открыто:** прогон на Docker sshd — в ближайший живой сеанс SFTP (решение координатора, не задача 13). Идёт
    через owner RPC Commander стенда, а не через `hub_sftp_*` (он отвечает только backend другого плагина):
    `tests/stands/sftp/live-conformance.mjs`, запуск — в `tests/stands/README.md`. Что не видно снаружи, помечено
    «на моке» (`provider-conformance.test.ts`). Запускается только по слову владельца.
  - **Открыто (до задач 9, 10, 12):** ветка набора с `opts.tls` проверена только на эталонных клиентах и
    подменных серверах (HTTPS и FTPS: учётные данные до `AUTH TLS`, канал данных с чужим листом, счётчики
    раздельные). Настоящие провайдеры S3, WebDAV и FTPS подключаются к ней в своих задачах.
- [ ] commit

**Сохранение времени при копии (S27, решение координатора 2026-11-28).** `openWrite(target, { tempName, size?, mtimeNs? })`: раннер
передаёт время источника из отпечатка плана; провайдер, который умеет, ставит его **до** публикации. Сделано для `local` (host-fs:
`futimes` на temp до rename, до ~0,5 мкс, потому что Node принимает секунды как double), для S3 (`x-amz-meta-mtime`). **Открыто:**
SFTP — в контракте Remote Hub нет setstat/utimes, Remote Hub не трогался; копия → sync на SFTP даёт `unknown`. Общий набор:
`preservesMtime: true` проверяет, что время источника видно у опубликованного файла в пределах точности провайдера.

### Задача 7: Дизайн экранов 2b (`/pd`)

Один проход по направлению v2, параллельно с задачами 1–6: список профилей,
формы профиля по протоколам, ввод секрета, закрепление TLS-отпечатка,
предупреждение FTP без шифрования, смена адресата профиля, матрица
возможностей endpoint, отказы `tls_rejected` и `capability_*`. Артборды в
`docs/design/stage-2b/`; утверждает владелец до UI задачи 5.

## Волна 1 — BB-хосты

### Задача 8 (S26): BB-хосты

После задач 4 и 6. Файлы — по ADR 0003 (вероятно `endpoints.ts`, `host-fs/*`).

- [x] Набор задачи 6 на втором BB-хосте — через owner RPC Commander стенда (`tests/stands/host/`, `COMMANDER_STAND=host`). Недостижимые через RPC случаи — в `unreachable` набора с причиной и покрыты прогоном на реальных файлах.
- [x] Test `host goes offline during copy → outcome_unknown; retry after reconnect gives one copy` (`host-offline.test.ts` на подделке канала и реальных файлах; живой прогон 1 ГиБ на стенде)
- [x] Живая проверка: файл 64 МиБ туда и обратно (SHA-256 `7c232225…802a` из детерминированного генератора `stream-fixture.ts`), temp нет на обеих сторонах
- [x] commit

**Итог S26 и ограничения второго хоста.**

- Второй хост (Linux, LXC) работает без отказов провайдера: список, stat, чтение, запись, mkdir, rename, удаление, замена. Честного `readOnly` не потребовалось.
- `caseSensitive: false` у Linux-хоста приходило из `endpoints.list()`: до первого `prepare` значение бралось по умолчанию. Теперь список спрашивает `home` у хоста (один раз, кэш на сеанс); недоступный хост показывается с `false` и спрашивается снова.
- Хосты не `connected` или не в фазе `active` скрыты (ADR 0003 §7).
- Потеря связи при `writeChunk`/`writeOpen` теперь `outcome_unknown` (была `connection_failed`, итог `failed`).
- Живой офлайн: 1 ГиБ Mac → второй хост, служба хоста остановлена на 100 МиБ: элемент `unknown` (`outcome_unknown`), на госте один `.part`; после запуска хоста повтор `completed`, остаётся один файл, SHA-256 равен источнику, `.part` убран.
- Если ответ на финальный `rename` потерян после его выполнения, элемент остаётся `unknown`: temp-запись не даёт доказательства (контракт 2a), повторной записи нет.
- Не относится к хосту: план `delete` вложенного дерева останавливается на конфликте `source_changed` у родителя, у которого только что удалили потомка (воспроизведено и на Mac). Стенд чистит дерево по уровням.
- **Регистр (ремонт S26).** Семантика — свойство каталога, не хоста. Хост отвечает на `caseAt` по записям самого каталога (кэш по dev+ino; пустой каталог или нет буквы для проверки → `null`, родитель не наследуется; Windows → `false`). Планировщик спрашивает лениво: только каталог (ближайший существующий), где два целевых имени различаются одним регистром; до плана и перед запуском. Недоказанный каталог → `invalid_path`. Обычные деревья не проверяются, лимита на число каталогов нет. Переименование `a`→`A` при флаге «чувствителен» отклоняется, если каталог не доказан чувствительным. Сравнение каталогов не склеивает `a` и `A` на одной стороне (пара → `differ` и `ambiguous`, синхронизация → конфликт `unknown`). Ограничение: точки монтирования и casefold внутри каталога, где нет двух имён с разницей в регистр, не проверяются.
- Отмена после отправки `writeOpen` и неподтверждённая очистка temp при `abort` (воркер вернул `orphanedTempPath`) → `outcome_unknown`; отключённый известный хост → повторяемый `connection_failed/host_offline`, задания над ним ждут в `interrupted`.
- Не проверено: Windows-хост, UNC, подписка `experimental_onWorkerExit` (не использована), распространение пакета на хост самим BB.

## Волна 2 — сетевые провайдеры (после 4, 5, 6)

Каждая задача: `src/adapters/bb/<proto>-provider.ts` + тест, стенд
`tests/stands/<proto>/compose.yml`, набор задачи 6 зелёный, матрица из ADR
0003 в `PLUGIN_OVERVIEW.md`, отказы через `CommanderErrorShape` с `reason`.

### Задача 9 (S27): S3-совместимые

Стенды MinIO (основной набор) и Garage (ключи `a//b`, `./c`, `../d`; MinIO их отвергает). Каталоги — префиксы; запись — только после пробы профиля или с `checkWindowConsent`; пробы `PutObject` и `CompleteMultipartUpload` отдельные; `rename` не объявляется (перемещение — по
правилу задачи 6, пакетное переименование S12 → `unsupported`); замена —
условной записью; большой файл — multipart (`WriteSession.kind: "direct"`).

- [x] Test `keys "x" and "x/y": both listed; read "x" reads the object; delete dir "x/" leaves key "x"`
- [x] Test (стенд Garage) `keys "a//b", "./c", "../d" → one read-only "other" per unrepresentable prefix, never removed by directory delete, alias has no NUL byte, key bytes on the server unchanged`
- [x] Test `plan built when only object "x" existed; "x/y" appears; executing the plan does not touch the directory x → changed_since_plan; the old object is reachable only as alias("x")`
- [x] Test `stale probe → atomicReplace dropped until a new owner profile_test; write with a check window (separate capability) only with a fresh probe that confirmed atomicity or the explicit checkWindowConsent; neither → unsupported/capability_write; PutObject and CompleteMultipartUpload conditions probed separately`
- [x] Test `fresh probe did NOT confirm atomicity and checkWindowConsent=false → unsupported/capability_write, 0 bytes written`
- [x] Test `1500 keys, 3 written during paging → each pre-existing key listed exactly once`
- [x] Test `copy then sync by size+mtime → equal (mtime in x-amz-meta-mtime)`
- [x] Test `upload interrupted after part 2 of 3 → outcome_unknown; retry → one object; no incomplete multipart left`
- [x] Test `lost CompleteMultipartUpload response + restart → done only by SHA-256, else unknown`
- [x] Test `batch rename plan on S3 → unsupported/capability_rename`
- [x] Test `redirect to other host, other port or https→http → refused, no Authorization sent there`
- [x] UI: матрица возможностей endpoint по артборду `capabilities` (дизайн 2b, утверждён владельцем) — после первого сетевого провайдера; в S24 отложена, потому что возможностей провайдеров тогда ещё не было
- [x] commit
- [ ] Если F4 (S16) расширят на этот протокол — пересмотреть места «допустимо без version» из отчёта S25 (коммит 47341c07: edit-files.ts, edit-host-client.ts, edit-operations.ts и связанные). Сейчас F4 работает только на local и sftp, подтверждение по SHA-256; у этого протокола есть ETag, поэтому сравнение должно идти через proof.ts

**Сделано и отклонения при выполнении (S27).**

- Файлы: `src/core/s3-keys.ts` (ключи ↔ путь, алиасы), `src/core/capability-matrix.ts`, `src/adapters/bb/{s3-client,s3-provider,s3-probe,s3-endpoint,pinned-tls}.ts`,
  `testing/{fake-s3-server,s3-kit,self-signed}.ts`, `src/ui/capability-matrix.tsx`, `tests/stands/s3/{compose.yml,stand.ts,s3.stand.test.ts}`.
  `ProviderKind` в `model.ts` += `"s3"` (иначе у `Endpoint` S3-провайдера нет вида); `EndpointView.provider` — объединение видов и протоколов.
- Отдельным коммитом ядра (`99dd8162`, решение координатора): `openWrite(..., { mtimeNs })` — время источника до публикации; local ставит его
  (`futimes`, до ~0,5 мкс), S3 пишет `x-amz-meta-mtime`; SFTP нет (нет setstat в Remote Hub) — открытый пункт. Общий набор: `preservesMtime`.
- Объявляются `list, stat, read, seek` всегда; `write, mkdir, remove` — при `writeAccess().write` (свежая проба с атомарным «создать» или `checkWindowConsent`);
  `atomicReplace` — только по свежей пробе. `remove` у S3 всегда с окном (сервер игнорирует `If-Match` у `DELETE`), в матрице «условно». `serverSideCopy` и
  `checksum` **не** объявляются (`CopyObject` с окном и `sha256` не реализованы; сверка идёт потоковым хешем через `read`). `rename` бросает
  `unsupported/capability_rename`.
- `abortDirect(…, uploadId: null, owner)`: S3 не отдаёт метаданные незавершённой загрузки (`ListMultipartUploads` без них), поэтому метка владельца
  хранится в памяти провайдера: после рестарта Commander находит загрузку только по `uploadId` из чекпоинта; брошенная при потерянном ответе на
  `CreateMultipartUpload` остаётся (совет — правило жизненного цикла `AbortIncompleteMultipartUpload`, ADR 0003 §5.7). Чужие загрузки того же ключа не
  трогаются.
- Листинг: у `ListObjectsV2` нет пользовательских метаданных, поэтому у каждого файла времени берётся `HEAD` (8 параллельно, кэш по ключу+ETag+LastModified).
  Объект `x` у границы страницы проверяется на префикс `x/` отдельным запросом, чтобы не получить `x` как каталог на одной странице и как объект на другой.
- Соединение после ответа ≥ 400 не переиспользуется: MinIO закрывает его сразу после 412, и следующий запрос получал `socket hang up`
  (воспроизведено без прокси на plain-порту).
- MinIO (RELEASE.2025-09-07) при существующем объекте `x` скрывает префикс `x/` в листинге: пара `x` + `x/y` проверяется на Garage и на фейковом сервере,
  на MinIO тест пропущен (`skipIf`).
- Образ MinIO — локальный, по digest из аудита (реестры недоступны) и после прогона **не удаляется**; образ Garage (digest из аудита) скачан и удалён.
- Стенд поднимает MinIO и Garage на свободных портах 127.0.0.1 за TLS-прокси процесса теста (самоподписанный сертификат, отпечаток закреплён): так
  набор идёт по HTTPS с пином. Garage: `profile_test` не подтвердил атомарность → набор идёт с `checkWindowConsent`, без `atomicReplace`.
- F4 (S16): не расширялся; пункт про `version` остаётся условным.
- **Repair по ревью (astra + opus).** Закрыты 1–11: закрытый провайдер и провайдер чужого адресата не читают секрет и не ходят в сеть; смена секрета
  сбрасывает открытое соединение (`onSecretChanged` + `secretRef` в настройках провайдера); каталог с маркером-содержимым не удаляется; алиасы с `/`
  внутри и неканоничные отвергаются; `DELETE` с `If-Match` при доказанной пробой условности (`atomicDelete`, `conditionalDelete`), окно только без доказательства;
  проба не пишет в занятый ключ (HEAD + `If-None-Match`), при версионировании сообщает, что версии остались; `abortDirect` без id при любой чужой загрузке
  ключа — `outcome_unknown`, `evidence` включает последнюю часть, совет `AbortIncompleteMultipartUpload` в итоге пробы и в ADR §5.7; чтение потоком с пределом
  длины; `readWindow` не объявляется; точность времени host-fs — `us`; тест «copy→sync на SFTP = unknown, не newer».
- **Repair 2.** Закрытие во время ожидания Vault (секрет не используется, 0 запросов); проба не удаляет второй раз (удалено — только HEAD 404; чужая
  замена остаётся, итог «left»), гонка первой записи пробы — `already_exists`; `abortDirect(…, saved)`: в намерение пишется `openedAt`, одиночный PUT
  (полное намерение без evidence) не ищет загрузок, пустой список для multipart/открытия — доказательство только через 150 с после открытия, иначе `outcome_unknown`;
  проверка начала и длины `Content-Range`; удаление маркера каталога с `If-Match` при доказанной условности; ETag HEAD сверяется с листингом;
  `proof.ts`: для пар с точностью `us` равенство по времени при |Δt| ≤ 1 мкс (`SET_TIME_TOLERANCE_NS`); sync: пара равного размера, где провайдеры не оба
  сохраняют время копии (`FileProvider.keepsCopyTime`), решается содержимым — SFTP после копии не даёт перезаписи ни в одном направлении.
- **Repair 3 (решение владельца: размер+время, хеш по галочке с показом объёма).** sync: пара равного размера, где провайдеры не оба сохраняют время
  копии, при сравнении по размеру и времени = `unknown` (0 чтений, 0 перезаписей, во всех направлениях); хеш — только при явном SHA-256.
  Оценка объёма и подтверждённый `estimateId` при SHA-256 обязательны для любого удалённого провайдера (признак — вид провайдера в `EndpointView`, не префикс id;
  неизвестный id не читается вовсе) — в сервере (`startScan`, `createSync`, поиск) и в UI (`SyncDialog`, `CompareView`). Пустой `ListMultipartUploads` после потерянного
  ответа на Create ничего не доказывает: без найденной и прерванной своей загрузки — всегда `outcome_unknown`; порог 150 с и `openedAt` убраны.
  Не переведены на признак провайдера: поиск по содержимому в UI (`search-panel`), правка F4 (`workspace.edit`) и подпись «SFTP» в `compare-view` — остаются по префиксу `sftp:`.
- **Реестр протоколов (общий коммит для S28–S30).** `ProviderKind` += webdav|smb|ftp; `protocol-registry.ts`: запись `{ kind, checker, createProvider, capabilities, home? }`,
  мультиплексор `ProfileChecker` (supports/probe по протоколу), `endpoints.ts` и `server.ts` берут протокол из реестра без `if` по имени, матрица — `MATRIX_BUILDERS` в ядре;
  незарегистрированный протокол → `unsupported` до подключения и чтения секрета; checker без пробной записи разрешён (FTP: итог `atomicCreate: false`). Протокол
  добавляется одной записью. `keepsTime` в пробе/`WriteAccess` (из свежей пробы; устаревшая снимает) и `FileProvider.keepsCopyTime` S3 — по нему; `fetchCertificate`/
  `describeCertificate` в `pinned-tls.ts` для S28/S30. Причины SMB: `unsupported/smb1`, `unsupported/name_not_representable`, `connection_failed/signature_required`,
  `consent_required/encryption_consent` — схема, строка UI, класс RPC (invalid; consent — forbidden; класса unavailable нет), текст агенту (`AGENT_REASON_TEXT`), тесты.
- **Repair реестра.** Матрица — один источник: `MatrixBuilder` лежит в записи протокола, сервер строит `ProfileView.matrix`, экран показывает её (таблицы `MATRIX_BUILDERS` в ядре нет);
  строка «время после копии» — «не проверено / не сохраняется / сохраняется · дата пробы» (фактический `keepsTime` свежей пробы); режим проверки «без пробного объекта»
  (`ProtocolEntry.writesTrial: false`, `ProfileChecker.writesTrial`): без токена, пути и метки в SQLite, `probeKey: null`; проба S3 проверяет время и у публикации по частям
  (`keeps_time_parts`), общий `keepsTime` — только если сохраняют оба пути.
- **Не сделано:** листинг по `LastModified` без `HEAD` (пункт «не блокирует»): без `x-amz-meta-mtime` «копия → sync = equal» не получить, поэтому `HEAD` на файл остаётся; кэш по ключу+ETag снижает повторные запросы.

### Задача 10 (S28): WebDAV

Стенды по ADR 0003: Apache mod_dav (условия через `If`), Go `x/net/webdav` и rclone (ETag есть, условия игнорируются); полные digest образов фиксируются при прогоне задачи 10. `rename` = MOVE с `Overwrite: F`; условный `MOVE`/`PUT` — по версии **назначения** (`If: <dest> ([etag])`) при пробе профиля; `atomicReplace` объявляется только по пробе. Удаление коллекции не объявляется: `unsupported` до отправки `DELETE` (на всех трёх серверах он рекурсивен).

- [ ] Test `MOVE onto existing target with replace false → already_exists, target untouched`
- [ ] Test `server without ETag → no atomicReplace; restart after lost PUT response with same size/time other bytes → unknown`
- [ ] Test `server with ETag that ignores conditions (Go, rclone) → probe fails → no atomicReplace; a stale conditional MOVE/PUT on such a server is never issued`
- [ ] Test `directory remove → unsupported before any DELETE is sent`
- [ ] Test `PUT interrupted → outcome_unknown; retry → one file`
- [ ] Test `copy then sync → equal (mtime via PROPPATCH) or precision "unknown" → unknown`
- [ ] Test `redirect to other host, other port or https→http → refused, no credentials sent there`
- [ ] Test `pinned TLS fingerprint differs → tls_rejected before credentials`
- [ ] commit
- [ ] Если F4 (S16) расширят на этот протокол — пересмотреть места «допустимо без version» из отчёта S25 (коммит 47341c07: edit-files.ts, edit-host-client.ts, edit-operations.ts и связанные). Сейчас F4 работает только на local и sftp, подтверждение по SHA-256; у этого протокола есть ETag, поэтому сравнение должно идти через proof.ts

### Задача 11 (S29): SMB

Путь по ADR 0003: отдельный бинарь `commander-smb-helper` (не helper архивов). Критерии S29 до принятия бинаря: строка в `bin/SHA256SUMS` и проверка SHA-256 перед каждым `spawn`; воспроизводимая сборка (повтор теста S21 с `ring`); две изолированные сборки без сети; `cargo audit`; ревью `build.rs` по итоговому `Cargo.lock`; запись лицензий в `THIRD_PARTY_NOTICES.md` (`ring` — ISC с фрагментами OpenSSL/SSLeay); замер размера. Подпись обязательна; SMB1 — отказ; `dfs = false`; `min_dialect = Smb030` только отказ от SMB 2.x. При `encryption:
"preferred"` данные могут идти открыто, а NTLM не доказывает подлинность
сервера — остаточный риск записывается в ADR 0003 и показывается в UI.

- [x] Test `server offering only SMB1 → unsupported/smb1, no auth sent`
- [x] Test `proxy that strips the SMB3 signature (Samba signs even with server signing = disabled) → refused before any file operation`
- [x] Test `encryption "preferred" without encryptionConsent → refused before connect`
- [x] Test `DFS link → refused, not followed: one TCP connection, no referral request on the wire` (было: «DFS referral to other server → 0 connections and 0 credentials there»; чужой адрес от основного не отличить, см. ADR 0003 «Итоги S29»)
- [x] Test `write interrupted → outcome_unknown; retry → one file` (и потерянный ответ на commit)
- [x] Test (заменён решением координатора 2026-11-29 вместо «round-trips through list and rename surrogate-exact») `list keeps the UTF-16 units of a lone-surrogate name exactly ({b} WTF-8); any operation on such a name → unsupported/name_not_representable with 0 requests (not even a helper); neighbouring names work` — ADR 0003 §2, поправка
- [x] commit

**Решения исполнителя S29 (согласованы с тредом Commander).** Имена с одиночным суррогатом — по поправке ADR 0003 §2 (крейт открывает имя
только через `&str`). Возможности записи SMB, как у остальных сетевых профилей, берутся из пробы `profile_test` (`probeWrite`: создать без
замены на существующее имя должно быть отказано, замена — состояться; метки пробы пишутся до первого запроса); без пробы — только
`list`/`stat`/`read`/`seek`. `keepsCopyTime` — истина (время источника ставится на temp до rename), точность `ns`. Стенд — Samba 4.17
(Debian 12 по digest), `COMMANDER_STAND=smb`. Новые причины ошибок (`smb1`, `name_not_representable`, `signature_required`,
`encryption_consent`) вносит общий коммит; до него провайдер ставит их приведением типа.

### Задача 12 (S30): FTP/FTPS

Стенд vsftpd 3.0.3 (явный и неявный TLS; отдельный контейнер без TLS для opt-in). У vsftpd нет `MLSD` и `MFMT`: точность `min` даёт `LIST`, секунды и запись времени — `MDTM` (`MDTM <время> <файл>` с контрольным чтением). Запись — только с `checkWindowConsent` (`STOR` и `RNTO` заменяют молча).

- [x] Test `no MDTM, minute LIST → mtimePrecision "min"; sync marks such pairs unknown`
- [x] Test `copy, then the target time confirmed by MDTM (MFMT or MDTM-set followed by a control read) → sync gives equal`
- [x] Test `no way confirmed the target time (no MFMT, MDTM-set failed or read back differently) → sync gives unknown, never newer, never overwrite`
- [x] Test `plaintext profile without consent → refused before connect`
- [x] Test `FTPS data channel without PROT P → refused`
- [x] Test `PASV/EPSV reply with foreign address → refused, 0 connections to the foreign address (fake server; the provider never forces enterPassiveModeIPv4, never overrides prepareTransfer, never sets allowSeparateTransferHost)`
- [x] Test (обязательный) `FTPS data channel: correct control certificate, a different leaf only on the data channel, full handshake (require_ssl_reuse=NO) → tls_rejected, 0 file bytes accepted`
- [x] Test `FTPS data channel: session resumption only from the verified control session of this profile and pin`
- [x] Test `write without checkWindowConsent → unsupported/capability_write`
- [x] Test `pinned TLS fingerprint differs → tls_rejected before USER/PASS`
- [x] Test `STOR interrupted → outcome_unknown; retry → one file`
- [x] Test `non-UTF-8 LIST name shown as bytes, download keeps bytes`
- [x] commit

**Сделано в S30 (2026-11-29).** `ftp-session.ts` (соединение: пин SHA-256 листа до `USER`/`PASS`, `PBSZ 0`/`PROT P` обязательны, EPSV/PASV только библиотечные, вежливый `QUIT`, повтор подключения), `ftp-provider.ts`, `ftp-wire.ts` (имена байтами, LIST/MLSD, MDTM), `ftp-probe.ts` (проверка профиля **без записи**), `ftp-endpoint.ts` (запись реестра), матрица в `capability-matrix.ts`; стенд `tests/stands/ftp` (vsftpd 3.0.3, 21 тест зелёный), подменный FTPS-сервер `testing/fake-ftp-server.ts`.

- Запись, переименование и удаление — только с `checkWindowConsent` (окно проверки); `mkdir` и чтение — без. `atomicReplace` не объявляется: замена → `unsupported/capability_atomicReplace` до касания цели.
- Запись: временное имя рядом (`STOR`, затем `APPE` по куску), публикация `RNTO`; пустая временная создаётся при открытии (раннер требует файл). Обрыв — `outcome_unknown`, `abort` убирает временную.
- Время: `LIST` — `min` (зона не передаётся, читается как UTC), старые записи без времени — `unknown`; `MDTM` уточняет до секунды. Время копии ставится `MFMT` или `MDTM <время> <файл>` с контрольным чтением; `keepsCopyTime` истинно только после подтверждённой установки (по факту, на этом соединении). На vsftpd установка подтверждается. Без подтверждения sync даёт `unknown` (правило S27 «размер+время без чтений»).
- Чтение с середины: `REST` + `RETR`; если файл продолжается, после нужного числа байт соединение сбрасывается (передачу нельзя остановить чисто).
- Листинг постраничный: курсор — последнее имя, каждый запрос заново листит каталог.
- Не проверено вживую: обрыв `STOR` на реальном сервере (на подменном), PASV с чужим адресом на реальном (vsftpd отвечает EPSV — подключения к чужому нет), 1 ГиБ (задача 13).

## Волна 3 — приёмка

### Задача 13 (S31): Нагрузка и сквозные проверки 2b

**Files:** `docs/stage-2b-acceptance.md`.

- [x] Таблица на протокол: возможность → `проверено вживую | на моке | не проверено` — [`stage-2b-acceptance.md`](../stage-2b-acceptance.md)
- [x] 1 ГиБ в обе стороны на каждом протоколе (стенд): SHA-256 совпадает, temp и незавершённых загрузок нет; время в таблицу — S3 (MinIO, Garage), WebDAV (Apache, Go, rclone), SMB, FTPS на Docker; SFTP — на Docker sshd прогнан набор инвариантов (10 PASS, 0 FAIL), 1 ГиБ в 2b не прогонялся; BB-хосты — 1 ГиБ обратно не проверен (см. приёмку)
- [x] Production-сборка панели на 100 000 записей, 3 прогона с load average: первая строка ≤ 1 с (177, 296, 197 мс); полная загрузка — базовый замер 4,6–6,3 с (цель на этап 5)
- [ ] Реальное хранилище владельца (S3 или NAS) — **не проверено (решение владельца 2026-11-29), не делается**. Было: по его «да»: отдельный префикс или каталог; листинг, загрузка 16 МиБ из генератора, скачивание, SHA-256 совпадает, удаление; других объектов не тронуто (листинг до и после равен)
- [x] Стенды удалены (контейнеры, образы, тома, временные ключи, строки `known_hosts`) — снимки Docker до и после совпадают; SFTP-стенд: строка `known_hosts` удалена, файл совпал с копией; стенд-BB, sshd и ключи удалены
- [x] Живая проверка BB (стенд-BB, слово владельца 2026-11-29): тела RPC `profile_set_secret` в журналах BB и на диске не найдены — приёмка, раздел «Журналы BB и profile_set_secret»

**Итог S31.** Приёмка — [`docs/stage-2b-acceptance.md`](../stage-2b-acceptance.md). Тяжёлые стенд-тесты (`tests/stands/*/*-heavy.stand.test.ts`, `COMMANDER_STAND_HEAVY=1`) и проба панели (`scripts/panel-probe/`) лежат в репозитории; литерал SHA-256 1 ГиБ потока — `STREAM_FIXTURE_SHA256[1024]`. Известные ограничения релиза, внесённые по решению владельца 2026-11-29: SMB проверен только на Samba в Docker (Windows и NAS не проверяются); реальное хранилище владельца не проверялось.

### Задача 14: Релиз 2b

- [x] `npm run check` ×3, `npm run build`, `check-build-output --release`, `check-manifests` на ветке этапа (9a517728, 2026-11-29; изолированная копия из `git archive` тоже зелёная)
- [x] `bb.description`, `PLUGIN_OVERVIEW.md`, `marketplace.json` — сверены с приёмкой; в обзоре исправлена строка о сохранении времени копии
- [ ] Слияние в `main`; push и `bb plugin install|update` — с «да» владельца

## Порядок

- Волна 0, параллельно: 1, 2, 3, 4, 7.
- 3b — после 2 (helper); его правки `job-runner.ts` сливаются после 3.
- 5 и 6 — после 4; UI задачи 5 — после утверждения макетов 7; 6 и 3/3b
  правят `job-runner.ts` — слияния последовательные: 3 → 3b → 6.
- Волна 1: 8 после 4 и 6.
- Волна 2: 9 → 10 → 11 → 12 в порядке владельца; соседние идут параллельно,
  если не правят одни файлы, и сливаются последовательно. 11 правит helper
  только после 2.
- Волна 3: 13, затем 14.
