# BB Commander — этап 2b: план реализации

> **Для исполнителей.** Каждая задача — срез. Перед запуском координатор
> (`thr_mn6uyba78h`) пишет по ней `docs/slices/S<n>-*.md` с тестами-литералами
> и раздаёт дешёвому исполнителю в его worktree от ветки этапа
> `feature/commander-stage-2b`; ревью — astra + opus; слияние `--no-ff` в ветку
> этапа делает тред Commander `thr_ba4dpyzux4`. Шаги — чекбоксы `- [ ]`.
> Процесс исполнителя: superpowers:test-driven-development.

**Цель:** закрыть хвосты 2a и подключить провайдеры BB-хосты, S3-совместимые,
WebDAV, SMB и FTP/FTPS — каждый со своей матрицей возможностей, принятой
вживую на Docker-стенде и один раз на реальном хранилище владельца.

**Архитектура:** каждый протокол — `FileProvider` (`src/core/provider.ts`) за
адаптером в `src/adapters/bb/<proto>-provider.ts`; планы, очередь, сверка,
права и UI этапов 1–2a не меняются. Профили подключений живут в Commander
(SQLite), секреты — ссылкой в `makosh-credential-vault`. Чего протокол не
умеет атомарно, провайдер не объявляет в `capabilities`; планировщик уже
отказывает по отсутствующей возможности.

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
| SMB | **решит аудит** (задача 4): Rust-helper с крейтом SMB2/3, `mount_smbfs`, JS-библиотека — итог в ADR 0003 |
| Хвосты 2a | **волна 0 этапа 2b** — до провайдеров |
| Живая приёмка | **Docker** (MinIO, WebDAV, Samba, vsftpd) **+ одна проверка на реальном хранилище** владельца (S3 или NAS) с тестовыми данными, по его «да» |
| Дизайн новых экранов | **один проход `/pd`** параллельно с волной 0 |

## Общие ограничения

Все ограничения [`stage-2a.md`](stage-2a.md#общие-ограничения) действуют
дальше. Добавляются:

- Порядок провайдеров: BB-хосты → S3 → WebDAV → SMB → FTP/FTPS.
- Профили S3/WebDAV/SMB/FTP — в Commander; секрет только ссылкой
  `vault:<id>` в `makosh-credential-vault`; значение секрета не попадает в
  RPC-ответы, логи, задания, SQLite Commander и ответы агенту.
- TLS проверяется всегда; самоподписанный сертификат — только закреплённым
  отпечатком SHA-256, который владелец подтвердил в UI. Отключить проверку
  нельзя.
- FTP без шифрования — предупреждение и явный opt-in владельца в профиле;
  агент такой профиль не включает.
- Возможность объявляется, только если протокол даёт её атомарно или с
  документированным окном проверки; иначе её нет в `capabilities`.
- Каждый провайдер проходит общий набор проверок провайдера (задача 6) на
  своём Docker-стенде; «готов по моку» не считается.
- Стенды — Docker на этой машине, `127.0.0.1`, без монтирования каталогов
  хоста; удаляются после прогона.
- Helper собирается воспроизводимо (задача 2) до любого его расширения.

## Что проверить на ревью

Случаи, которых дизайн прямо не называет; тесты закреплены за задачами:

1. S3 без настоящих каталогов: ключи `a/`, `a//b`, ключ и «каталог» с одним
   именем (`x` и `x/y`) — листинг показывает обе записи, удаление каталога не
   трогает соседний ключ (задача 9).
2. Сервер без точного времени (FTP без `MDTM`, LIST с точностью до минуты,
   S3 — время загрузки) — `mtimePrecision` честный, синхронизация по
   размеру+времени не объявляет «новее» при грубой точности (задачи 9, 12).
3. Сертификат сменился после закрепления — `tls_rejected`, данные не
   читаются, текст владельцу без деталей цепочки (задачи 6, 9–12).
4. Имена не в UTF-8 на FTP и SMB — показываются как байтовые, операции над
   ними не теряют байты (задачи 11, 12).
5. Обрыв посреди загрузки: S3 multipart и FTP STOR — `outcome_unknown`,
   повтор не создаёт второй копии, незавершённый multipart убирается
   (задачи 9, 12).

---

## Волна 0 — хвосты 2a

### Задача 1 (S20): Тестовый драйвер SQLite

На свежем `npm ci` готовая сборка `better-sqlite3@12.11.1` падает на Node
24.20 (`Statement::~Statement`, SIGABRT при сборке мусора) — 3 тестовых файла.

**Files:** Modify `package.json`, `package-lock.json`, `.github/workflows/ci.yml`
(шаг Commander), `docs/plans/stage-2b.md` (отметка).

- [ ] Воспроизвести на чистой копии (`git archive` + `npm ci --cache $TMPDIR/…`): `npm run check` → SIGABRT в `job-store-sqlite.test.ts`
- [ ] Исправить одним из: версия `better-sqlite3`, где дефект исправлен; `npm rebuild better-sqlite3 --build-from-source` в `postinstall`/CI; `engines.node` — выбор записать с причиной
- [ ] Чистая копия: `npm run check` ×3 зелёный; CI-шаг Commander зелёный на ветке
- [ ] commit

### Задача 2 (S21): Воспроизводимая сборка helper

**Files:** Create `helper/rust-toolchain.toml`, `scripts/build-helper.sh`;
Modify `helper/.cargo/config.toml`, `bin/SHA256SUMS`, `.github/workflows/ci.yml`,
`THIRD_PARTY_NOTICES.md` (если меняются крейты).

**Produces:** `scripts/build-helper.sh` — единственный способ собрать
`bin/commander-archive-helper`: точная версия rustc и target
`aarch64-apple-darwin`, `--remap-path-prefix` для исходников, registry и
target-dir, `SOURCE_DATE_EPOCH`, фиксированный `target-dir`, `--locked`.

- [ ] Тест-скрипт: две сборки в разных каталогах и под разными `$HOME` дают одинаковый SHA-256
- [ ] Пересобранный бинарь → новый `bin/SHA256SUMS`; `check-build-output --release` зелёный
- [ ] CI: пересборка из исходника равна `bin/SHA256SUMS`, иначе красный
- [ ] commit

### Задача 3 (S22): Скорость чтения SFTP

Живой прогон 2a: 1 ГиБ local → SFTP 49,2 с, SFTP → local 134,7 с (2,7×).
Цель: чтение ≤ 2× записи на том же стенде.

**Files:** Modify `src/adapters/bb/sftp-provider.ts`, `src/core/job-runner.ts`
(только окно чтения), `docs/stage-2a-acceptance.md`.
Если узкое место в Remote Hub (`hub_sftp_op read`) — задача делится: правка
Remote Hub идёт в треде `remote-hub` (`thr_8uce6fi5qg`), Commander ждёт его
релиза.

- [ ] Профиль чтения 1 ГиБ: где время (запросы RPC, base64, запись на диск); вывод в acceptance-документ
- [ ] Test `job runner keeps at most N=4 reads in flight per item and writes in offset order`
- [ ] Test `cancel with 4 reads in flight → no write after cancel, temp removed`
- [ ] Живой замер 1 ГиБ в обе стороны (Docker sshd, `known_hosts` — после «открой секреты» владельца); строка в таблицу
- [ ] commit

### Задача 3b (S14b): Создание архивов и доступ к ним

Продолжение S14 (`docs/slices/S14-archives.md`, часть «pack»), исполнитель
S14 `thr_c6npqvkrkw`.

**Files:** Modify `src/core/planner.ts`, `src/core/job-runner.ts`,
`src/adapters/bb/archive-writer.ts`, `src/adapters/bb/agent-tools.ts`,
`src/adapters/bb/cli.ts`, `src/adapters/bb/rpc-handlers.ts`,
`src/ui/queue.tsx`, `src/ui/pane.tsx`.

**Produces:** план `pack` (source `read`, target `write`; temp + rename с
`expectTarget`); агентский вид заданий отдаёт элементам только `code/reason`
без имён; CLI `bb makosh-commander pack|extract`.

- [ ] Test `pack of 3 files then list shows the same 3 names and sizes`
- [ ] Test `pack target appeared between plan and commit → conflict target_changed, nothing replaced`
- [ ] Test `agent with read on source and write on target can plan pack; without write → forbidden`
- [ ] Test `queue card with 5000 refused items shows 50 lines and «ещё 4950»`
- [ ] Test `special_file entry in archive → unsupported/special_file`
- [ ] Обновить `bb.description`, `PLUGIN_OVERVIEW.md`, `marketplace.json` (создание архивов); `check-manifests`
- [ ] commit

## Волна 0 — основа провайдеров

### Задача 4 (S23): Аудит протоколов и ADR 0003

**Files:** Create `docs/adr/0003-stage-2b-providers.md`,
`research/providers.md`; Modify `docs/security.md`.

Решает, с доказательствами (код, лицензия, версия, сопровождение, запущено
на стенде или нет):

- контракт `makosh-credential-vault` для Commander: какие RPC доступны
  плагину, где живёт значение секрета (процесс сервера Commander или helper),
  отзыв, что видит владелец; если контракта для чтения чужим плагином нет —
  минимальная правка Vault отдельной задачей в его треде;
- библиотека для S3 (SigV4, multipart, условная запись `If-None-Match`/`If-Match`),
  WebDAV (MOVE с `Overwrite: F`, `If` с ETag), FTP/FTPS (явный и неявный TLS,
  `MLSD`/`MDTM`, пассивный режим), SMB2/3 (подпись, шифрование SMB3) — три
  пути из решения владельца;
- матрица возможностей каждого протокола: `list stat read write mkdir rename
  remove atomicReplace serverSideCopy seek checksum`, окна проверки для
  `expectTarget` и `expect`;
- закрепление TLS-отпечатка и где оно хранится;
- работает ли уже `host:<id>` на втором BB-хосте (а не только на этом), что
  для этого нужно от SDK.

- [ ] Каждый кандидат запущен на Docker-стенде (минимальный list/read/write) или помечен «не запускался»
- [ ] ADR 0003 «принят» с матрицей; правки `security.md`; ревью astra + opus до кода задач 5–12
- [ ] commit

### Задача 5 (S24): Профили подключений

**Files:** Create `src/core/connection-profile.ts`,
`src/adapters/bb/profile-store-sqlite.ts`, `src/adapters/bb/vault-client.ts`,
`src/ui/profiles.tsx`; Modify `src/core/model.ts` (`EndpointId` +=
`(s3|webdav|smb|ftp):<uuid>`), `src/adapters/bb/migrations.ts` (миграция 11
`connection_profiles`), `src/adapters/bb/endpoints.ts`,
`src/adapters/bb/agent-grants.ts`, `src/core/wire/rpc.ts`.

**Consumes:** ADR 0003 (задача 4), макеты `/pd`.
**Produces:**
- `ConnectionProfile = { id: uuid; protocol: "s3" | "webdav" | "smb" | "ftp"; name: string; host: string; port: number; tls: "required" | "implicit" | "none"; tlsPin: string | null; secretRef: string | null; options: ProtocolOptions; createdAt: string }` (strict zod; `tls: "none"` только для `ftp` и только с `plaintextConsent: true`).
- `VaultClient { put(value): Promise<string>; get(ref): Promise<Uint8Array>; remove(ref): Promise<void> }` — по ADR 0003.
- RPC владельца `profile_list|create|update|remove|test`; агентам — только
  гранты по профилю, как у SFTP.

- [ ] Test `profile json and SQLite row never contain the secret bytes "s3cr3t-fixture"`
- [ ] Test `ftp profile with tls "none" and no plaintextConsent → invalid`
- [ ] Test `stage-1 and stage-2a job rows load after migration 11 (fixture DBs)`
- [ ] Test `removed profile → its endpoint disappears, queued jobs on it fail with not_found, not crash`
- [ ] Test `agent without grant does not see the profile endpoint in commander_endpoints`
- [ ] UI по макету; снимки 1440/768
- [ ] commit

### Задача 6 (S25): Общий набор проверок провайдера

**Files:** Create `src/adapters/bb/testing/provider-conformance.ts`,
`tests/stands/README.md`, `tests/stands/<proto>/compose.yml` (по задаче
провайдера); Modify `vitest.config.ts` (проект `stand`, запускается только с
`COMMANDER_STAND=<proto>`).

**Produces:** `runProviderConformance(name, make: () => Promise<FileProvider>, opts: { caps: Capability[]; caseSensitive: boolean })` —
одни и те же проверки для каждого провайдера: листинг постранично (≤ 1000,
курсор), `stat` несуществующего → `null`, `read` с `expect` → `changed_since_plan`,
`openWrite` эксклюзивен, `rename` с `expectTarget` и `"absent"`, `remove`
непустого каталога → отказ, имена Unicode/NFD и 255 байт, отмена в пределах
одного запроса, отсутствующая возможность → `unsupported`.

- [ ] Test: набор зелёный на `LocalProvider` и `SftpProvider` (Docker sshd) без правок этих провайдеров — или найденные расхождения заведены отдельными пунктами
- [ ] commit

### Задача 7: Дизайн экранов 2b (`/pd`)

Один проход по направлению v2, параллельно с задачами 1–6: список профилей,
форма профиля по протоколам, закрепление TLS-отпечатка, предупреждение FTP без
шифрования, матрица возможностей endpoint, отказ `tls_rejected`. Артборды в
`docs/design/stage-2b/`; утверждает владелец до UI задачи 5.

## Волна 1 — BB-хосты

### Задача 8 (S26): BB-хосты

**Files:** по ADR 0003; вероятно `src/adapters/bb/endpoints.ts`,
`src/adapters/bb/host-fs/*`.

- [ ] Набор задачи 6 на втором BB-хосте (если ADR 0003 нашёл его недоступным — задача сводится к честному `readOnly`/скрытию и записи в ограничения)
- [ ] Test `host goes offline during copy → item outcome_unknown, retry after reconnect gives one copy`
- [ ] Живая проверка на втором хосте владельца (какой — спросить при старте задачи)
- [ ] commit

## Волна 2 — сетевые провайдеры (после 4, 5, 6)

Каждая задача: `src/adapters/bb/<proto>-provider.ts` + тест, Docker-стенд
`tests/stands/<proto>/`, набор задачи 6 зелёный, матрица возможностей из ADR
0003 в `PLUGIN_OVERVIEW.md`, отказы через `CommanderErrorShape` с `reason`.

### Задача 9 (S27): S3-совместимые

Стенд MinIO. Каталоги — префиксы; `rename` нет (копия+удаление не
атомарны — возможность не объявляется, перемещение = план copy + delete);
`atomicReplace` через условную запись; большой файл — multipart.

- [ ] Test `keys "x" and "x/y" both listed; deleting dir "x/" leaves key "x"`
- [ ] Test `mtimePrecision is "s"; sync by size+mtime with 1 s precision does not mark equal-second files newer`
- [ ] Test `upload interrupted after part 2 of 3 → outcome_unknown; retry → one object; no incomplete multipart left`
- [ ] Test `pinned TLS fingerprint differs → tls_rejected before any request body`
- [ ] commit

### Задача 10 (S28): WebDAV

Стенд — WebDAV-сервер в Docker (выбор в ADR 0003). `rename` = MOVE с
`Overwrite: F`; `expectTarget` через ETag, если сервер его даёт, иначе окно
проверки документируется.

- [ ] Test `MOVE onto existing target with replace false → already_exists, target untouched`
- [ ] Test `server without ETag → atomicReplace not in capabilities`
- [ ] commit

### Задача 11 (S29): SMB

Путь по ADR 0003. Подпись SMB обязательна; SMB1 — отказ.

- [ ] Test `server offering only SMB1 → unsupported/smb1, no auth sent`
- [ ] Test `non-UTF-8 name round-trips through list and rename byte-exact`
- [ ] commit

### Задача 12 (S30): FTP/FTPS

Стенд vsftpd (явный TLS; отдельный контейнер без TLS для opt-in).

- [ ] Test `no MDTM → mtimePrecision "min"; sync marks such pairs "unknown", not newer`
- [ ] Test `plaintext profile without consent → refused before connect`
- [ ] Test `STOR interrupted → outcome_unknown; retry → one file`
- [ ] Test `non-UTF-8 LIST name shown as bytes, download keeps bytes`
- [ ] commit

## Волна 3 — приёмка

### Задача 13 (S31): Нагрузка и сквозные проверки 2b

**Files:** `docs/stage-2b-acceptance.md`.

- [ ] Таблица на протокол: возможность → `проверено вживую | на моке | не проверено`
- [ ] 1 ГиБ в обе стороны на каждом протоколе (стенд), SHA-256 и отсутствие temp
- [ ] Production-сборка панели на 100 000 записей (не проверялось в 2a)
- [ ] Одна живая проверка на реальном хранилище владельца (S3 или NAS), тестовые данные, по его «да»; уборка
- [ ] Стенды удалены (контейнеры, образы, тома, временные ключи, строки `known_hosts`)

### Задача 14: Релиз 2b

- [ ] `npm run check` ×3, `npm run build`, `check-build-output --release`, `check-manifests` на ветке этапа
- [ ] `bb.description`, `PLUGIN_OVERVIEW.md`, `marketplace.json` — новое поведение и матрицы
- [ ] Слияние в `main`; push и `bb plugin install|update` — с «да» владельца

## Порядок

Волна 0: 1, 2, 3, 3b и 4 параллельно; 7 (дизайн) параллельно; 5 и 6 после 4.
Задача 2 закончена до любой правки helper (3b, 11). Волна 1: 8 после 4–6.
Волна 2: 9 → 10 → 11 → 12 в порядке владельца; соседние могут идти
параллельно, если не правят одни файлы, — сливаются последовательно.
Волна 3: 13, затем 14.
