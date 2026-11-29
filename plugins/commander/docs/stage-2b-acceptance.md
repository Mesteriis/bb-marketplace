# Приёмка этапа 2b: матрицы провайдеров и нагрузка

Срез S31 (задача 13 плана [`stage-2b.md`](plans/stage-2b.md)). Дата замеров: 2026-11-29. Ветка: `feature/commander-2b-s31-thr_zgztedscz7`, ревизия кода до этого документа: `337e5a01`.

**Значения клеток** — ровно три: «проверено вживую», «на моке», «не проверено».

- **проверено вживую** — реальный сервер или реальные файлы: Docker-стенд (`COMMANDER_STAND=<proto>`, `tests/stands/<proto>/`), host-fs на реальных файлах через harness SDK, живой стенд BB с вторым хостом. Для протоколов с проверкой по TLS-прокси стенда это настоящий сервер за прокси процесса теста.
- **на моке** — подменный сервер процесса теста (в памяти), мок Remote Hub, подмена канала или helper.
- **не проверено** — теста нет, либо возможность к протоколу не применима (тогда в скобках сказано). Источник истины — код и тесты репозитория на ревизии выше, не память: что не найдено в тестах, помечено «не проверено».

В клетке после значения — ссылка на файл теста (путь) и имя набора или теста в кавычках; `№N` — номер случая общего набора `runProviderConformance` (таблица ниже). Каждая клетка «вживую» опирается на случай, который набор для этого протокола запускает: список запускаемых случаев вычислен по `planConformance(options)` каждого набора на этой ревизии.

**Живая часть со словом владельца и решения владельца:**

| Что | Статус |
|---|---|
| SFTP на Docker sshd: набор через Commander стенда BB, `tests/stands/sftp/live-conformance.mjs` | проверено вживую 2026-11-29 (тред Commander, слово владельца): 10 PASS, 7 MOCK-ONLY, 0 FAIL — раздел «SFTP на Docker sshd» |
| Живая проверка BB: пишет ли BB тела RPC `profile_set_secret` в свои журналы ([S24](slices/S24-profiles-notes.md)) | проверено вживую 2026-11-29 на стенде-BB (тред Commander): значение не найдено — раздел «Журналы BB и profile_set_secret» |
| Реальное хранилище владельца (S3 или NAS) | не проверено (решение владельца 2026-11-29) |
| SMB на Windows или NAS | не проверяется (решение владельца 2026-11-29), известное ограничение релиза |

## Случаи общего набора

`runProviderConformance` — [`provider-conformance.ts`](../src/adapters/bb/testing/provider-conformance.ts). Номер — порядок в `conformanceCases`; «T» — отдельный случай набора для TLS-провайдеров.

| № | Имя случая |
|---|---|
| 0 | declares exactly the expected capabilities |
| 1 | lists page by page with a small limit: at most the limit a page, a cursor, every entry exactly once |
| 2 | lists page by page: at most 1000 entries a page, a cursor, every entry exactly once |
| 3 | stat of an entry that does not exist is null |
| 4 | read with a stale expect is changed_since_plan; with the current version it reads |
| 5 | openWrite is exclusive: a second open of the same temp name is already_exists |
| 6 | rename checks expectTarget (absent and a fingerprint) before it renames |
| 7 | removing a non-empty directory is refused and removes nothing |
| 8 | a directory emptied by removing its child is removed with its current fingerprint |
| 9 | keeps Unicode in NFD form and a 255-byte name exactly |
| 10 | after a cancel every further call is refused as cancelled and no request is sent |
| 11 | a read cancelled while its request is held in flight sends no further request: the count is exactly the same after it settles |
| 12 | a missing "write" capability is refused as unsupported |
| 13 | a missing "mkdir" capability is refused as unsupported |
| 14 | a missing "rename" capability is refused as unsupported |
| 15 | a missing "remove" capability is refused as unsupported |
| 16 | a replacement is atomic, or refused as unsupported/capability_atomicReplace with the target untouched and no temp |
| 17 | a provider that keeps the time publishes the source's time, within its own precision |
| 18 | a changed target is never overwritten silently: commit with a stale expectTarget is refused and the target stays |
| T | a pinned fingerprint that differs → tls_rejected before any credentials or content |

## Матрицы по возможностям

Столбцы — протоколы. «BB-хосты» — второй хост BB (Linux, LXC) живого стенда S26 через owner RPC Commander; случаи, которые план выразить не может, перечислены как `unreachable` в `host.stand.test.ts` и там помечены «не проверено» с указанием, где тот же код проверен на реальных файлах.

### local

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №1; [provider-listing-full.test.ts](../src/adapters/bb/provider-listing-full.test.ts) «LocalProvider (real files through the host harness)», полный листинг №2 |
| stat: отсутствующая запись — null (№3) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → точный код `changed_since_plan`: проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №4 (случай читает с `0n`); чтение со смещением: проверено вживую · [host-fs.test.ts](../tests/host-fs/host-fs.test.ts) «reports a sparse 5 GiB file in decimal and reads at large offsets» |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №5, №18 |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №16 |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №6 |
| remove файла (№8; без возможности — №15) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №7 |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | NFD и 255 байт: проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №9; байты вне UTF-8: вживую только на Linux · [host-fs.test.ts](../tests/host-fs/host-fs.test.ts) «lists an undecodable byte without replacement» (на macOS, где шли проверки приёмки, пропущен: APFS не хранит такие имена) |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №10, №11 |
| сохранение времени при копии (№17) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №17; [copy-keeps-time.test.ts](../tests/host-fs/copy-keeps-time.test.ts) |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №18 |
| TLS и закрепление отпечатка самоподписанного листа | не проверено (не применимо: локальные файлы) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | не проверено (не применимо) |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | на моке · [host-offline.test.ts](../src/adapters/bb/host-offline.test.ts) (подмена канала, реальные файлы) |
| листинг > 1000 записей при параллельной записи | не проверено (не проверено: в наборе нет такого случая для local) |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | не проверено (не применимо) |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №0 (включая `serverSideCopy` и `checksum`) |
| `serverSideCopy`, `checksum` | проверено вживую · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «LocalProvider (real files through the host harness)» №0; [host-fs.test.ts](../tests/host-fs/host-fs.test.ts) (объявляются и реализованы) |

1 ГиБ в обе стороны и много мелких файлов на local: **проверено вживую** на реальных файлах в 2a ([stage-2a-acceptance.md](stage-2a-acceptance.md), «Замеры»: local → local, 1 ГиБ записанных данных, SHA-256 совпал; 100 000 файлов по 1 КиБ). Здесь — источник и приёмник замеров 2b.

### SFTP

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «lists 1005 entries page by page…» (№2); №1 — на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №1, №2 |
| stat: отсутствующая запись — null (№3) | проверено вживую · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «stat of an entry that does not exist is null»; на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | вживую: чтение с 0, отказ по устаревшему `expect` — HTTP 409 · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «read with a stale expect is refused…» (проверка принимает любой 409 или текст `changed_since_plan`, offset не задаётся); точный код и чтение со смещением: на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №4 и [sftp-provider.test.ts](../src/adapters/bb/sftp-provider.test.ts) |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №5 (№18 не применим: нет atomicReplace) |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | замена, итоговые байты и уборка `.part`: проверено вживую · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «the first replacement on SFTP passes…»; атомарность публикации и ветка отказа: на моке · [sftp-provider.test.ts:477](../src/adapters/bb/sftp-provider.test.ts) «without posix-rename, commit with replace is unsupported, not a remove and rename» и [:488](../src/adapters/bb/sftp-provider.test.ts) «atomicReplace is learned at runtime…» (живой прогон их не различает) |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «rename onto an existing name is a conflict…»; устаревший отпечаток `expectTarget` — на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №6 |
| remove файла (№8; без возможности — №15) | проверено вживую · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «a directory with children is deleted children first and nothing is left»; на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №7 |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | проверено вживую (NFD, 255 байт) · [live-conformance.mjs](../tests/stands/sftp/live-conformance.mjs) «keeps Unicode in NFD form and a 255-byte name exactly»; байты вне UTF-8 — на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №9 |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №10, №11 |
| сохранение времени при копии (№17) | на моке · [sftp-provider.test.ts](../src/adapters/bb/sftp-provider.test.ts) (не сохраняется: в контракте Remote Hub нет setstat; «копия → sync» даёт `unknown`) |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №4 (версия — размер и время) |
| TLS и закрепление отпечатка самоподписанного листа | не проверено (не применимо: ключ хоста SSH проверяет Remote Hub) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | не проверено (не применимо; host key — Remote Hub) |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | проверено вживую · 2a: `docker pause` при передаче 256 МиБ → `unknown/outcome_unknown`, повтор — одна копия ([stage-2a-acceptance.md](stage-2a-acceptance.md), «Зависание передачи и таймаут SFTP»); в 2b на Docker sshd не повторялся |
| листинг > 1000 записей при параллельной записи | не проверено |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | не проверено (не применимо) |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №0 |
| `serverSideCopy`, `checksum` | на моке · [provider-conformance.test.ts](../src/adapters/bb/provider-conformance.test.ts) «SftpProvider (Remote Hub mock, not Docker sshd)» №0 (не объявляются) |

1 ГиБ в обе стороны: **на моке** (дисковый мок Remote Hub, SHA-256 совпал, [stage-2a-acceptance.md](stage-2a-acceptance.md), «Сквозные проверки ТЗ», «Большие файлы»). Живой прогон 2a по реальному sshd: local → SFTP 49,2 с, SFTP → local 134,7 с ([plans/stage-2b.md](plans/stage-2b.md), задача 3), SHA-256 этого прогона в репозитории не записан. В 2b на Docker sshd прогнан только набор инвариантов (ниже), 1 ГиБ — **не проверено** в 2b.

### BB-хосты

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №1 (№2 недостижим через RPC; 1005 каталогов одним планом — тот же файл, «the 1005-entry case») |
| stat: отсутствующая запись — null (№3) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → `changed_since_plan`: проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №4 (случай читает с `0n`); чтение со смещением: не проверено (отдельного теста нет) |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №4, №16, №17 (№5 и №18 недостижимы через RPC; тот же код на реальных файлах — LOC) |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №16 |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | не проверено (на втором хосте недостижим через RPC (`unreachable` в H2); тот же код на реальных файлах — LOC №6) |
| remove файла (№8; без возможности — №15) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | не проверено (недостижим через RPC (`unreachable` в H2): план удаляет детей сам; тот же код — LOC №7) |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | NFD и 255 байт: проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №9; байты вне UTF-8: не проверено |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | не проверено (счётчик запросов был бы счётчиком клиента RPC (`unreachable` в H2); тот же код — LOC) |
| сохранение времени при копии (№17) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №17 |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | проверено вживую · [host.stand.test.ts](../tests/stands/host/host.stand.test.ts) «second BB host through the owner RPC of a live stand» №4 (№18 недостижим через RPC; тот же код — LOC №18) |
| TLS и закрепление отпечатка самоподписанного листа | не проверено (не применимо) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | не проверено (не применимо) |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | проверено вживую · S26: служба хоста остановлена на 100 МиБ → `unknown`, после запуска повтор `completed`, один файл ([plans/stage-2b.md](plans/stage-2b.md), «Итог S26»); [host-offline.test.ts](../src/adapters/bb/host-offline.test.ts) |
| листинг > 1000 записей при параллельной записи | не проверено |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | не проверено (не применимо) |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | не проверено (через RPC не видно (`unreachable` в H2); LOC №0) |
| `serverSideCopy`, `checksum` | не проверено (через RPC не видно; LOC №0) |

1 ГиБ в обе стороны: **не проверено**. Вживую (S26, [plans/stage-2b.md](plans/stage-2b.md), «Итог S26»): 64 МиБ туда и обратно, SHA-256 `7c232225…802a` из детерминированного генератора [`stream-fixture.ts`](../src/adapters/bb/testing/stream-fixture.ts) ([host.stand.test.ts](../tests/stands/host/host.stand.test.ts)); 1 ГиБ Mac → второй хост — в одну сторону, при остановке службы на 100 МиБ и повторе (SHA-256 равен источнику). 1 ГиБ обратно не гонялся.

### S3

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №1, №2 (MinIO и Garage); [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «1500 keys, 3 written during paging» |
| stat: отсутствующая запись — null (№3) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → точный код `changed_since_plan`: проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №4 (случай читает с `0n`); чтение со смещением: проверено вживую · [s3.stand.test.ts:119, :140](../tests/stands/s3/s3.stand.test.ts) «a copy of 17 MiB goes by multipart…» (файл 17 МиБ читается окнами по 4 МиБ со смещением) |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №5, №18 (прямая запись, не temp: №5 завершается abort; №18 — только MinIO (Garage без atomicReplace)) |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №16 (MinIO — замена; Garage — отказ) |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №1 (каталог — маркер ключа) |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №14 (возможность не объявлена, отказ проверен) |
| remove файла (№8; без возможности — №15) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №7 |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | NFD и 255 байт: проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №9; байты вне UTF-8: на моке проверено только чтение по байтовому псевдониму `{b}`, который Commander строит для непредставимого ключа · [s3-provider.test.ts:31](../src/adapters/bb/s3-provider.test.ts) «keys "x" and "x/y"»; хранение ключа с невалидным UTF-8 на сервере — не проверено |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №10, №11 |
| сохранение времени при копии (№17) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №17 (`x-amz-meta-mtime`) |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №18; «the owner's probe on the real servers»: MinIO — If-None-Match и условный CompleteMultipartUpload; Garage — не атомарна, запись только с согласием владельца |
| TLS и закрепление отпечатка самоподписанного листа | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №0 (стенд за TLS-прокси с закреплённым самоподписанным листом: весь набор идёт по HTTPS с пином) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | на моке · [provider-conformance.ts](../src/adapters/bb/testing/provider-conformance.ts) «a pinned fingerprint that differs → tls_rejected before any credentials or content» против подменного TLS-сервера (`startFakeTlsServer`), в наборе S3S и S3M, [s3-provider.test.ts](../src/adapters/bb/s3-provider.test.ts) |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | на моке · [s3-provider-runner.test.ts](../src/adapters/bb/s3-provider-runner.test.ts) «upload cut after part 2 of 3 → outcome_unknown; the restart aborts it, the retry leaves one object and no incomplete upload» |
| листинг > 1000 записей при параллельной записи | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «1500 keys, 3 written during paging: each pre-existing key listed exactly once» (MinIO и Garage) |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | на моке · [s3-provider.test.ts](../src/adapters/bb/s3-provider.test.ts) «redirects never carry credentials» |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №0 (MinIO и Garage объявляют разное — по пробе) |
| `serverSideCopy`, `checksum` | проверено вживую · [s3.stand.test.ts](../tests/stands/s3/s3.stand.test.ts) «S3Provider on minio» и «S3Provider on garage» №0 (не объявляются: набор требует точного совпадения возможностей) |

1 ГиБ в обе стороны: **проверено вживую** — [таблица ниже](#1-гиб-в-обе-стороны-стенды), стенд-тест `tests/stands/s3/s3-heavy.stand.test.ts`.

### WebDAV

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №1, №2 (Apache, Go, rclone) |
| stat: отсутствующая запись — null (№3) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → точный код `changed_since_plan`: проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №4 (случай читает с `0n`); чтение со смещением: проверено вживую · [webdav.stand.test.ts:210](../tests/stands/webdav/webdav.stand.test.ts) |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №5, №18 (№18 — только Apache) |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №16 (Apache — замена; Go и rclone — отказ) |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №6 (MOVE с `Overwrite: F`) |
| remove файла (№8; без возможности — №15) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №15 (Go и rclone: возможность не объявлена, отказ проверен; Apache: удаление файла с проверкой версии — на моке, [webdav-provider.test.ts](../src/adapters/bb/webdav-provider.test.ts) «a file is removed after its version is checked») |
| remove каталога: непустой отказан, ничего не удалено (№7) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «DELETE of a non-empty collection is recursive on the server, so the provider refuses a directory before sending anything» (каталог WebDAV не удаляется никогда) |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | NFD и 255 байт: проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №9; «names are kept byte for byte: spaces, '&', '#', '%', NFD, a name of 255 bytes»; байты вне UTF-8: не проверено |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №10, №11 |
| сохранение времени при копии (№17) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №17 (Apache — свойство; rclone — `X-OC-Mtime`, секунды; Go — не сохраняет (случай не применяется)) |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №18; «the owner's probe on the real servers»: Apache — `If`/`If-None-Match`/MOVE/DELETE; Go и rclone — условия игнорируются |
| TLS и закрепление отпечатка самоподписанного листа | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №0 (то же) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | на моке · тот же случай набора против подменного TLS-сервера (DAVS, DAVM), [webdav-provider.test.ts](../src/adapters/bb/webdav-provider.test.ts) «a pinned fingerprint that differs → tls_rejected, and the server saw no request and no credentials» |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | на моке · [webdav-provider-runner.test.ts](../src/adapters/bb/webdav-provider-runner.test.ts) «the PUT of the temp is cut → outcome_unknown…» |
| листинг > 1000 записей при параллельной записи | не проверено |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | на моке · [webdav-provider.test.ts](../src/adapters/bb/webdav-provider.test.ts) «a redirect to another port, another host or plain HTTP is refused…» |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №0 (Apache / Go / rclone объявляют разное — по пробе) |
| `serverSideCopy`, `checksum` | проверено вживую · [webdav.stand.test.ts](../tests/stands/webdav/webdav.stand.test.ts) «WebdavProvider on apache / go / rclone» №0 (не объявляются (то же)) |

1 ГиБ в обе стороны: **проверено вживую** — [таблица ниже](#1-гиб-в-обе-стороны-стенды), стенд-тест `tests/stands/webdav/webdav-heavy.stand.test.ts`.

100 файлов по 64 КиБ в атомарном режиме (Apache): **проверено вживую** — [таблица ниже](#100-файлов-по-64-киб-apache-атомарный-режим), `tests/stands/webdav/webdav-heavy.stand.test.ts`.

### SMB

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №1, №2 |
| stat: отсутствующая запись — null (№3) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → точный код `changed_since_plan`: проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №4 (случай читает с `0n`); чтение со смещением: не проверено (теста со смещением для SMB нет) |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №5, №18 |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №16 (замена объявляется по пробе и согласию владельца (`checkWindowConsent`); стенд идёт с согласием) |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №6 |
| remove файла (№8; без возможности — №15) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №7 |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №9 (одиночный суррогат UTF-16: список точный, операции → `unsupported/name_not_representable` — на моке, [smb-provider.test.ts](../src/adapters/bb/smb-provider.test.ts) «names with a lone UTF-16 surrogate») |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №10, №11 |
| сохранение времени при копии (№17) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №17; «a copy that keeps the source time, then a sync by size and time → equal pair» |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №18; «SMB stand: the probe»: создание и замена атомарны на Samba |
| TLS и закрепление отпечатка самоподписанного листа | не проверено (не применимо: SMB3, подпись и шифрование; отказ без подписи — «a proxy that strips the signature», стенд, вживую) |
| неверный отпечаток → отказ до учётных данных и до байтов файла | не проверено (не применимо) |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «a write cut in flight → outcome_unknown; the retry makes exactly one file…» и «the answer to the commit is lost…» (TCP-прокси стенда) |
| листинг > 1000 записей при параллельной записи | не проверено |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «a DFS link is not followed: refused, one TCP connection, and no referral request on the wire»; чужой адрес реферала от основного не отличить (ADR 0003, «Итоги S29») |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №0 |
| `serverSideCopy`, `checksum` | проверено вживую · [smb.stand.test.ts](../tests/stands/smb/smb.stand.test.ts) «SMB (Samba, signing mandatory, encryption required)» №0 (не объявляются (то же)) |

1 ГиБ в обе стороны: **проверено вживую** — [таблица ниже](#1-гиб-в-обе-стороны-стенды), стенд-тест `tests/stands/smb/smb-heavy.stand.test.ts`.

### FTP/FTPS

| Возможность | Значение и свидетельство |
|---|---|
| list: страницы ≤ 1000, курсор, каждая запись ровно один раз (№1, №2) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №1, №2 |
| stat: отсутствующая запись — null (№3) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №3 |
| read, чтение с середины (seek), устаревший `expect` → changed_since_plan (№4) | чтение с 0 и устаревший `expect` → точный код `changed_since_plan`: проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №4 (случай читает с `0n`); чтение со смещением (REST): на моке · [ftp-provider.test.ts](../src/adapters/bb/ftp-provider.test.ts) «a read from the middle: REST gives the bytes from the offset…» |
| write: эксклюзивное создание temp, запись, публикация (№5, №18) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №5 (№18 не применим: нет atomicReplace) |
| замена цели: атомарна или отказ `unsupported/capability_atomicReplace` до касания цели (№16) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №16 (отказ: замена не объявляется) |
| mkdir (создаёт каталоги в №1, №2; без возможности — №13) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №1 |
| rename с проверкой `expectTarget` (№6; без возможности — №14) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №6 |
| remove файла (№8; без возможности — №15) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №8 |
| remove каталога: непустой отказан, ничего не удалено (№7) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №7 |
| имена: NFD и 255 байт (№9); байты вне UTF-8 | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №9; «a name that is not UTF-8 is listed as bytes, and the content comes back byte for byte» |
| отмена: после отмены вызовы отказаны, запрос в полёте не плодит запросов (№10, №11) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №10, №11 |
| сохранение времени при копии (№17) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №17; «a copy keeps its time where vsftpd's MDTM set is read back, and sync then says equal; otherwise it says unknown» |
| условная запись и версии: цель не перезаписывается молча (№18, №4, проба профиля) | на моке · [ftp-provider.test.ts](../src/adapters/bb/ftp-provider.test.ts) «a write without checkWindowConsent → unsupported/capability_write, nothing is connected», «a target that appeared before the publish is not replaced: already_exists, its content stays» (условной записи в FTP нет: окно проверки, запись только с `checkWindowConsent`; вживую проверен лишь устаревший `expect` при чтении — №4) |
| TLS и закрепление отпечатка самоподписанного листа | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «implicit TLS works with the same kind of pin»; весь набор — явный FTPS с пином |
| неверный отпечаток → отказ до учётных данных и до байтов файла | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «a pinned fingerprint that differs → tls_rejected before USER: vsftpd logged no new USER» |
| обрыв или потеря ответа при записи → `outcome_unknown`, повтор даёт одну копию, temp и незавершённые загрузки убраны | на моке · [ftp-provider.test.ts](../src/adapters/bb/ftp-provider.test.ts) «STOR interrupted → outcome_unknown…», [ftp-repair.test.ts](../src/adapters/bb/ftp-repair.test.ts) «426 after bytes were accepted»; обрыв `STOR` на реальном vsftpd не проверялся |
| листинг > 1000 записей при параллельной записи | не проверено |
| перенаправления и чужие адреса не получают учётных данных (HTTP-редирект, DFS, `PASV`) | на моке · [ftp-provider.test.ts](../src/adapters/bb/ftp-provider.test.ts) «a PASV reply with a foreign address → refused, 0 connections to the foreign address»; на живом vsftpd — только EPSV: [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «a foreign PASV address: nothing connects to it» |
| объявление возможностей по пробе профиля (`ProviderCaps`; №0, №12–№15) | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №0 |
| `serverSideCopy`, `checksum` | проверено вживую · [ftp.stand.test.ts](../tests/stands/ftp/ftp.stand.test.ts) «FtpProvider (vsftpd 3.0.3, explicit TLS)» №0 (не объявляются (то же)) |

1 ГиБ в обе стороны: **проверено вживую** — [таблица ниже](#1-гиб-в-обе-стороны-стенды), стенд-тест `tests/stands/ftp/ftp-heavy.stand.test.ts`.

## 1 ГиБ в обе стороны (стенды)

Данные — детерминированный поток [`stream-fixture.ts`](../src/adapters/bb/testing/stream-fixture.ts): блок j = SHA-256(`commander-s26:` + j), 1024 МиБ. Литерал SHA-256 файла — `adb6bb991f29cbc9e9257ce8e574a2534bcb36a13cddd19c835efccf2a107c92`; он посчитан независимой реализацией (python3 hashlib по той же формуле) и записан в `STREAM_FIXTURE_SHA256[1024]`, а не берётся из этого же прогона. `scripts/gen-fixtures.mjs` (случайные байты, у них нет фиксированного хеша) для 1 ГиБ на стендах не использован — так SHA-256 сверяется с литералом. Метод: `local → сервер` и `сервер → local` — задания копирования через `JobRunner` (`verify: size`), источник — `LocalProvider` на реальных файлах; после скачивания SHA-256 файла, пришедшего обратно, сверяется с литералом (равенство доказывает целостность обоих направлений). После загрузки список каталога сервера содержит только `gib.bin`; остатки сервера — `serverLeftovers` (S3: `ListMultipartUploads` и все ключи под префиксом; FTP: файлы каталога данных из контейнера; WebDAV и SMB: полный обход дерева через провайдер). Локально после прогона в каталогах источника и приёмника только `gib.bin`.

Машина: MacBook Pro, Apple silicon (darwin/arm64, Darwin 27.0.0); параллельно работали другие треды (load average 7–16); Node v24.20.0; 18 ядер (по `os.cpus()`). Load average — 1 / 5 / 15 минут в начале и в конце прогона.

| Стенд | Загрузка на сервер, с | Скачивание с сервера, с | SHA-256 против литерала | Остатки на сервере | Load average (начало → конец) | Время |
|---|---:|---:|---|---|---|---|
| S3 minio | 27,0 (37,9 МиБ/с) | 11,0 (93,3 МиБ/с) | совпал | нет | 7,06 / 10,73 / 12,46 → 14,99 / 12,21 / 12,86 | 2026-11-29T14:57:34Z |
| S3 garage | 31,2 (32,8 МиБ/с) | 12,0 (85,3 МиБ/с) | совпал | нет | 14,99 / 12,21 / 12,86 → 16,09 / 12,76 / 12,98 | 2026-11-29T14:58:56Z |
| SMB Samba (signing + encryption) | 11,9 (85,9 МиБ/с) | 14,9 (68,7 МиБ/с) | совпал | нет | 15,76 / 12,80 / 12,99 → 14,57 / 12,81 / 12,96 | 2026-11-29T15:00:09Z |
| FTPS vsftpd explicit | 9,6 (107 МиБ/с) | 14,8 (69 МиБ/с) | совпал | нет | 14,76 / 12,88 / 12,99 → 12,38 / 12,59 / 12,87 | 2026-11-29T15:01:13Z |
| WebDAV apache | 25,8 (39,7 МиБ/с) | 14,9 (68,5 МиБ/с) | совпал | нет | 9,90 / 12,00 / 12,65 → 13,62 / 12,59 / 12,82 | 2026-11-29T15:02:51Z |
| WebDAV go | 13,9 (73,5 МиБ/с) | 15,0 (68,2 МиБ/с) | совпал | нет | 13,62 / 12,59 / 12,82 → 15,63 / 13,68 / 13,22 | 2026-11-29T15:04:07Z |
| WebDAV rclone | 17,5 (58,5 МиБ/с) | 13,9 (73,7 МиБ/с) | совпал | нет | 15,63 / 13,68 / 13,22 → 13,54 / 13,42 / 13,15 | 2026-11-29T15:05:15Z |

На Go и rclone после прогона в корне остаются **пять объектов пробы** `.commander-probe-…` (владелец-проба `profile_test` не может удалить их без условного DELETE, путь она показывает владельцу): они сделаны пробой в `beforeAll`, а не передачей, и в столбец «остатки» не входят (список — поле `probeObjects` в логе). Передача оставила на сервере только `gib.bin`.

**Разброс.** Повторы одного кода при разном load average (7–16 на 18 ядрах, другие треды работали параллельно) отличаются до двух раз: первый успешный запуск FTPS (load average 16,5 в конце) — загрузка 20,8 с, скачивание 26,5 с (лог `heavy-ftp-probe-run.jsonl`), итоговый запуск — 9,6 и 14,8 с. Цифры таблицы — один прогон на стенд, не медиана; для сравнения протоколов между собой они не годятся, это подтверждение, что 1 ГиБ проходит, и порядок величины. Генерация 1 ГиБ потока перед прогоном занимает 31–51 с и во времени сторон не учтена (`generateMs` в логе).

## 100 файлов по 64 КиБ, Apache, атомарный режим

Один план копирования на 100 файлов (`verify: size`), `WebdavProvider` на Apache mod_dav с подтверждённой пробой атомарности (резервирование, загрузка, `MOVE`). Время — весь план; на файл — частное.

| Стенд | Файлы | Проверка | Всего, с | На файл | Остатки на сервере | Load average (начало → конец) |
|---|---|---|---:|---:|---|---|
| WebDAV apache atomic | 100 × 64 КиБ | size | 223,8 | 2238,13 мс | нет | 15,16 / 14,97 / 14,12 → 7,07 / 10,86 / 12,52 |

Apache отвечает слабым ETag первую секунду после изменения: провайдер ждёт сильного ETag (по коду [`webdav-provider.ts`](../src/adapters/bb/webdav-provider.ts): `STRONG_WAIT_MS = 600` × `STRONG_TRIES = 4`, `SETTLE_MS = 1100`), поэтому атомарная запись одного файла стоит около 2,2 с независимо от размера. Это вывод из констант кода и общего времени, отдельно по шагам время не мерили. 100 файлов — 3 мин 44 с; для каталогов с тысячами мелких файлов на Apache атомарный режим заметно дорог.

## Панель на 100 000 записей (production-сборка)

**Метод.** `npm run build` (`bb plugin build`) на этой ревизии прошёл с кодом 0 (`dist/app.js` 556 621 байт, `dist/app.css` 121 266 байт). Сам `dist/app.js` загружается только в живом BB (ему нужен рантайм SDK), поэтому браузерная проба собирает **те же исходники** `app.tsx` и `src/ui/*` production-сборкой Vite (`vite build`, `minify: true`, `NODE_ENV=production`, без sourcemap), подставив вместо `@get-bb/plugin-sdk/app` заглушку ([`scripts/panel-probe/sdk-shim.tsx`](../scripts/panel-probe/sdk-shim.tsx)); настоящий сервер Commander (`server.ts`) отвечает на `/rpc` поверх рабочего процесса host-fs ([`scripts/panel-probe/backend.mjs`](../scripts/panel-probe/backend.mjs)), политика S16 включена (`experimental_paths.dataDir`). Каталог — 100 000 файлов `item-000000.bin` … `item-099999.bin` по 1 КиБ, создаётся самим прогоном (`scripts/panel-probe/probe.mjs`), левая панель открывает его, правая — пустой домашний каталог. Браузер — headless Chromium 156 (`chromium_headless_shell`, Playwright core), окно 1440×900, чистый профиль, каждый прогон — новая страница и новый процесс сервера. «Первая строка» — первая строка файла, нарисованная после двух кадров (`requestAnimationFrame` ×2), от начала навигации; «полная загрузка» — сводка панели перестала писать «Загружено N записей…» и показывает 100000 записей (тоже после двух кадров). Запуск: `node scripts/panel-probe/probe.mjs` из `plugins/commander`.

| Прогон | Load average до прогона (1 / 5 / 15 мин) | Первая строка | ≤ 1 с | Полная загрузка всех записей | Записей / запросов `dir_list` |
|---|---|---|---|---:|---:|
| 1 | 9,99 / 12,65 / 12,91 | 177 мс | да | 4,6 с | 100000 / 101 |
| 2 | 9,67 / 12,54 / 12,87 | 296 мс | да | 6,3 с | 100000 / 101 |
| 3 | 9,22 / 12,39 / 12,82 | 197 мс | да | 4,8 с | 100000 / 101 |

Критерий задачи 13 — первая строка ≤ 1 с — **выполнен во всех трёх прогонах** (177, 296 и 197 мс). Полная загрузка всех записей — базовый замер (4,6–6,3 с); цель на этап 5, критерием не является. Сравнение с 2a (dev-режим Vite, [stage-2a-acceptance.md](stage-2a-acceptance.md), «Оптимизация S19a»): первая строка 0,38–0,65 с, все страницы 9,2–12,5 с при load average 7–11 — production-сборка быстрее, но нагрузка машины и сборка различаются, прямым сравнением «до/после» это не является.

Дополнительно, первый запуск пробы (домашний каталог правой панели ошибочно указывал на тот же каталог, так что **обе панели одновременно** грузили по 100 000 записей: 200 000 записей, 200 запросов `dir_list`): прогон 1: первая строка 538 мс, полная загрузка 11,9 с; прогон 2: первая строка 231 мс, полная загрузка 13,3 с; прогон 3: первая строка 201 мс, полная загрузка 10,9 с. Логи обоих запусков — в хранилище треда S31.

## Уборка стендов

Прогоны шли на Docker этой машины, `127.0.0.1`, образы по digest (стенды s3, webdav) или собранные локально из базового образа по digest (smb, ftp), каталоги хоста в контейнеры не монтировались. После каждого прогона стенд-тест сам выполняет `docker compose down --volumes --remove-orphans` и удаляет образы, скачанные или собранные для прогона (Garage, Apache httpd, hacdias/webdav, rclone, образы Samba и vsftpd). Образ MinIO и базовый `debian:12` на машине были до прогона и не удалялись.

Проверка (снимок `docker ps -a`, `docker images --digests`, `docker volume ls`, `docker network ls` до первого прогона и после последнего): **ни одного нового** контейнера, образа, тома и сети, и ни одной записи, пропавшей из прежнего списка; после каждого из пяти запусков (webdav, s3, smb, ftp, webdav-повтор) отдельный снимок по именам `commander*`, `stand*`, образам `httpd`, `webdav`, `rclone`, `garage`, `vsftpd`, `samba` не содержит ничего нашего (в двух первых снимках — только чужой контейнер `commander-2a-v.*`, см. ниже). Временные каталоги `commander-heavy-*` в `$TMPDIR` удалены. Первый прогон FTP был прерван мной вручную (зависание из-за неверного отпечатка в самом тесте, исправлено): его контейнеры, сеть и образ удалены командами `docker rm -f -v`, `docker network rm`, `docker rmi` по именам стенда, проверено тем же снимком. Временных ключей и строк `known_hosts` прогоны не создавали (пароли стендов — случайные, одноразовые, в памяти теста). Чужой контейнер другого треда (`commander-2a-v.*`) во время прогонов был на машине и не тронут.

Логи прогонов — в хранилище треда: `heavy.jsonl` (замеры), `run-*.log` (вывод vitest), `docker-before.txt`, `docker-now.txt`, `docker-after.txt`, `panel.jsonl`.

## Как повторить

```sh
# из plugins/commander, Docker запущен
COMMANDER_STAND=s3     COMMANDER_STAND_HEAVY=1 COMMANDER_HEAVY_LOG=heavy.jsonl npx vitest run --project stand s3-heavy
COMMANDER_STAND=webdav COMMANDER_STAND_HEAVY=1 COMMANDER_HEAVY_LOG=heavy.jsonl npx vitest run --project stand webdav-heavy
COMMANDER_STAND=smb    COMMANDER_STAND_HEAVY=1 COMMANDER_HEAVY_LOG=heavy.jsonl npx vitest run --project stand smb-heavy
COMMANDER_STAND=ftp    COMMANDER_STAND_HEAVY=1 COMMANDER_HEAVY_LOG=heavy.jsonl npx vitest run --project stand ftp-heavy
node scripts/panel-probe/probe.mjs     # панель, 3 прогона; PROBE_LOG=panel.jsonl записывает строки
```

Без `COMMANDER_STAND_HEAVY=1` тяжёлые файлы пропущены целиком (стенд даже не поднимается), обычный `COMMANDER_STAND=<proto>` 1 ГиБ не гоняет.

## SFTP на Docker sshd (тред Commander, 2026-11-29)

С «открой секреты» владельца в треде Commander. Стенд: изолированный BB 0.50.1 (свой HOME и каталог данных), Commander с ветки
этапа `337e5a01`, Remote Hub — сборка приёмки 2a, Docker sshd на `127.0.0.1`; harness S22 (`RUN-V`).

- `node tests/stands/sftp/live-conformance.mjs <стенд>`: код 0; **10 PASS, 7 MOCK-ONLY, 0 FAIL**. Среди PASS — «a directory with
  children is deleted children first and nothing is left» (задача 3c на настоящем sshd). MOCK-ONLY — инварианты уровня провайдера,
  которых не видно через RPC Commander; они покрыты `provider-conformance.test.ts` на моке Remote Hub.
- 1 ГиБ на Docker sshd в 2b не прогонялся (живой замер 2a и S22 — в [stage-2a-acceptance.md](stage-2a-acceptance.md)).
- `known_hosts`: перед записью — копия; добавлена одна строка ключа тестового sshd; после прогона удалена ровно она, файл совпал с
  копией (diff пуст), строк для порта стенда 0 (и в `known_hosts.old`), копия удалена. Значения ключей в журналы не выводились.
- Уборка: грант записи отозван; порты BB закрыты, процессов стенда нет (`ps` вне песочницы); контейнер и образ sshd удалены;
  каталог стенда с HOME, данными BB и ключом клиента удалён.

## Журналы BB и `profile_set_secret` (тред Commander, 2026-11-29)

Метод — [`slices/S24-profiles-notes.md`](slices/S24-profiles-notes.md), на стенде-BB (BB 0.50.1, свой HOME и каталог данных), рабочий
BB не затрагивался. Credential Vault хранит мастер-ключ в Keychain, поэтому на стенде его заменял подставной плагин с тем же id
`makosh-credential-vault` (те же RPC, записи в памяти, без Keychain и диска); системных окон не было.

- Через RPC владельца создан пробный профиль FTP (`127.0.0.1`), введён синтетический пароль `s3cr3t-fixture-<24 hex>`; в Vault — 1 запись.
- Поиск значения по всему стенду (3180 файлов: `data/bb.db*`, база Commander `data/plugins/makosh-commander/data.db-wal`, `bb.log`,
  HOME, tmp) — **0 находок**; в системном журнале macOS за 20 минут — **0**; строк `bb.log` с именем метода `profile_set_secret` — 0.
- Контроль охвата: имя пробного профиля найдено в `data.db-wal` Commander — поиск доходит до базы плагина.
- Профиль удалён, записей в Vault 0; значение после удаления не найдено. Стенд с тестовым секретом удалён.
- Не проверено: настоящий Credential Vault (шифрованная запись в его SQLite) — на стенде он заменён; для журналов BB это не важно.

## Не проверено

Собрано по срезам S20–S30 (документы `docs/slices/`, [ADR 0003](adr/0003-stage-2b-providers.md) §6–§8, [`PLUGIN_OVERVIEW.md`](../PLUGIN_OVERVIEW.md), [план 2b](plans/stage-2b.md)) и по столбцам таблиц выше. Каждая строка: что именно, почему не проверено, что нужно для проверки.

### Ждёт владельца или решено владельцем

| Что именно | Почему не проверено | Что нужно для проверки |
|---|---|---|
| **Реальное хранилище владельца (S3 или NAS)**: листинг, загрузка 16 МиБ, скачивание, SHA-256, удаление, листинг до и после | Решение владельца 2026-11-29: не делать | Только новое решение владельца; тестовый префикс или каталог |
| **SMB на Windows или NAS** | Решение владельца 2026-11-29: не проверяется; **известное ограничение релиза**, внесено в `PLUGIN_OVERVIEW.md` и в план. Проверена только Samba 4.17 в Docker (Debian 12) | Windows Server с SMB 3 или NAS с подписью и шифрованием SMB3; стенд вне Docker |

### Остальное

| Что именно | Почему не проверено | Что нужно для проверки |
|---|---|---|
| **SFTP 1 ГиБ в 2b** на Docker sshd | В 2b на sshd прогнан только набор инвариантов (`live-conformance.mjs`); передача 1 ГиБ не повторялась. Последний живой замер — S22 на коде 2a: local → SFTP 39,0 с, SFTP → local 69,3 с, SHA-256 совпал ([stage-2a-acceptance.md](stage-2a-acceptance.md), раздел S22) | Стенд S22 (`RUN-V`, режим `sftp-1g`) на ветке этапа, строка `known_hosts` по слову владельца |
| **Журналы BB с настоящим Credential Vault** | На стенде-BB Vault заменён подставным плагином в памяти: настоящий хранит мастер-ключ в Keychain, а системные окна на стенде запрещены. Проверено, что BB не пишет тело `profile_set_secret` в журналы; запись в шифрованную SQLite настоящего Vault не проверялась | Стенд с настоящим Vault и Keychain по слову владельца (или Vault с тестовым ключом вне Keychain) |
| **Истёкшая сессия SMB на реальном сервере** (`SESSION_EXPIRED`, `USER_SESSION_DELETED` после входа): чтение переподключается один раз, мутация — `outcome_unknown` без повтора ([S29, круг 2 п. 3](slices/S29-smb.md)) | У Samba на стенде нет короткого таймаута сессии; проверено подделанным ответом (стенд-тесты «an unsigned "session lost" answer…» с прокси) | Samba или Windows с коротким `session timeout`/`deadtime` и клиентом, молчащим дольше него; или принудительный сброс сессии на сервере |
| **Путь осиротевшего temp в очереди BB**: после неподтверждённого `abort` (SMB — потеря helper; WebDAV без условного DELETE — `leavesTemp`; FTP — `.part` без доказательства владения) очередь показывает путь temp владельцу (`smbTempHint`, `ui/queue.tsx`), удалить его может только владелец | Показ пути проверен только тестами UI на jsdom и на моках; на живом BB и на реальном сервере владелец temp не удалял | Живой BB с Commander, обрыв записи на реальном сервере (SMB, WebDAV Go/rclone, FTP), проверка строки очереди и ручного удаления |
| **Обрыв записи на реальном сервере S3, WebDAV, FTP**: `outcome_unknown`, повтор — одна копия, нет незавершённых загрузок | Проверено на подменных серверах и мок-тестах ([`s3-provider-runner.test.ts`](../src/adapters/bb/s3-provider-runner.test.ts), [`webdav-provider-runner.test.ts`](../src/adapters/bb/webdav-provider-runner.test.ts), [`ftp-provider.test.ts`](../src/adapters/bb/ftp-provider.test.ts)); на реальном vsftpd обрыв `STOR` не гонялся (план, S30). Вживую обрыв проверен только на SMB (прокси стенда) | Прокси, обрывающий TCP на стенде (как `smb-proxy.ts`), для MinIO/Garage, Apache/Go/rclone, vsftpd |
| **Потеря ответа на `CreateMultipartUpload` на реальном S3 после рестарта Commander** | Незавершённую загрузку без id Commander после рестарта не находит без `ListMultipartUploads` с доказательством; пустой список ничего не доказывает → `outcome_unknown`. Известное ограничение: правило бакета `AbortIncompleteMultipartUpload` ([`PLUGIN_OVERVIEW.md`](../PLUGIN_OVERVIEW.md), «Limits») | Стенд, теряющий ответ на `CreateMultipartUpload` и рестарт сервера Commander |
| **Неверный отпечаток TLS против реальных серверов S3 и WebDAV**: отказ до учётных данных | Случай набора идёт против подменного TLS-сервера (`startFakeTlsServer`); у FTP добавлен случай на живом vsftpd (журнал не получил `USER`) | Второй прокси стенда с другим листом на портах MinIO/Garage/Apache и подсчёт запросов на сервере |
| **Редиректы S3 и WebDAV на реальных серверах** | Только подменные серверы ([`s3-provider.test.ts`](../src/adapters/bb/s3-provider.test.ts), [`webdav-provider.test.ts`](../src/adapters/bb/webdav-provider.test.ts)) | Стенд, отвечающий 30x на другой хост, порт и `http` |
| **`PASV` с чужим адресом на реальном FTP-сервере** | vsftpd отвечает `EPSV`: подключения к чужому нет; путь `PASV` проверен подменным сервером | Сервер, отвечающий только на `PASV` с чужим адресом |
| **DFS-реферал SMB на чужой сервер** | Чужой адрес от основного не отличить (ADR 0003, «Итоги S29»): проверено, что ссылка DFS не разыменовывается и реферал не запрашивается | DFS-пространство имён с реальным корнем и целью на другом хосте |
| **Закрепление сертификата частного УЦ** ([ADR §6](adr/0003-stage-2b-providers.md)) | Не проверено; не поддерживается — закрепляется только самоподписанный лист (отказ при закреплении) | Решение владельца поддержать, и стенд с частным УЦ |
| **Листинг > 1000 записей при параллельной записи на WebDAV, SMB, FTP, local** | Случай есть только у S3 (стенд «1500 keys, 3 written during paging»); у остальных — постраничный проход без записи | Вариант случая набора с записью между страницами |
| **`x` и `x/y` на MinIO** | MinIO (RELEASE.2025-09-07) скрывает префикс `x/` при существующем объекте `x`: тест на MinIO пропущен (`skipIf`), проверено на Garage и подменном сервере | Версия MinIO, которая листит оба; или признать поведение сервера |
| **Второй хост BB: случаи, недостижимые через owner RPC**; 1 ГиБ обратно; Windows-хост, UNC, подписка `experimental_onWorkerExit`, распространение пакета на хост самим BB | Список `unreachable` в `host.stand.test.ts`; 1 ГиБ в одну сторону — при офлайне; на машине нет Windows-хоста; подписка не использована ([план, итог S26](plans/stage-2b.md)) | Живой стенд BB со вторым хостом; Windows-хост BB |
| **Сохранение времени копии на SFTP** | Ограничение, не дефект: в контракте Remote Hub нет `setstat`; «копия → sync» даёт `unknown` | Правка Remote Hub (его тред) |
| **F4 (редактор S16) на S3, WebDAV, SMB, FTP** | F4 работает только на local и SFTP; места «допустимо без version» из отчёта S25 пересмотрены не были ([план, задача 10](plans/stage-2b.md)) | Расширение F4 на протокол и пересмотр `edit-files.ts`, `edit-host-client.ts`, `edit-operations.ts` через `proof.ts` |
| **Панель: полная загрузка 100 000 записей** | Цель ≤ 1 с относится к первой строке; полная загрузка — базовый замер, цель на этап 5 | Работа этапа 5 |

