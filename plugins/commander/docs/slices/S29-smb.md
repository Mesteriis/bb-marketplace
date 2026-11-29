# S29 — провайдер SMB (задача 11 плана 2b)

Основание: [ADR 0003](../adr/0003-stage-2b-providers.md) §2 («SMB: три пути», «Итоги S29»), [план 2b](../plans/stage-2b.md), задача 11.
База: ветка S27 (`feature/commander-2b-s27-s3-thr_a96pkbabrc`), реестр протоколов S27 подтягивается мержем — провайдер
регистрируется одной записью (`kind: "smb"`) после него.

## Что сделано

| Что | Где |
|---|---|
| Бинарь `commander-smb-helper` (крейт `smb` 0.12.1, `min_dialect = Smb030`, `dfs = false`, NTLM, без гостя) | `smb-helper/` |
| Кадры и протокол | `src/core/wire/smb-protocol.ts` (кадры — архивного helper: `archive-protocol.ts`) |
| Клиент процесса: проверка SHA-256 перед **каждым** `spawn`, `need_secret` → кадр `0x03`, отмена, сторож RSS, перезапуск | `src/adapters/bb/smb-helper.ts` |
| Провайдер | `src/adapters/bb/smb-provider.ts` |
| Имена UTF-16 ↔ `NameSegment` (WTF-8) | `src/core/smb-names.ts` |
| Сборка, сумма, воспроизводимость | `scripts/build-smb-helper.sh`, `scripts/test-build-smb-helper.sh`, `scripts/helper-sums.mjs` (строка на каждый бинарь), `scripts/check-build-output.mjs` (оба бинаря) |
| Лицензии | `THIRD_PARTY_NOTICES.md` («Commander SMB helper»), `scripts/check-notices.mjs` (обе таблицы) |
| Стенд Samba | `tests/stands/smb/` (`COMMANDER_STAND=smb`) |

## Протокол helper

Кадры: `[u32 LE длина][тип]`, тип 1 — JSON, 2 — данные (`u32 reqId` + байты), 3 — секрет (`u32 reqId` + UTF-8, только в сторону
helper). Лимиты: управляющий ≤ 1 МиБ, данные ≤ 4 МиБ, секрет ≤ 1024 байта; длина проверяется до выделения памяти.
Запросы идут по одному; во время запроса читается только `cancel`.

| Запрос | Ответ |
|---|---|
| `connect{host,port,share,username,domain,encryption,timeoutMs}` | `need_secret` → кадр `0x03` → `ok` (секрет зануляется после передачи в крейт; в JSON его нет) |
| `list{path,cursor,limit}` | `ok{entries,cursor}` (страница ≤ 1000; курсор — последнее имя в единицах UTF-16, без состояния в helper) |
| `stat{path}` | `ok{found,entry}` |
| `read{path,offset,length}` | кадры данных + `ok{before,after}` (состояние записи до и после чтения: сверяет адаптер через `proof.ts`) |
| `mkdir`, `rename{from,to,replace}`, `remove{path,kind}` | `ok` |
| `open_write{path,mtimeNs}` → `{wid}`, `write{wid,offset}` + кадр данных, `commit{wid,to,replace}`, `abort_write{wid}` | `ok`; `commit` отдаёт `entry` опубликованной записи |
| `close` | `ok` |

Имя — `{s: текст}` или `{u: [единицы UTF-16]}`. Ошибки — `{t:"err", code, reason?, message}`; сообщение фиксированное, без адресов и
имён.

## Правила провайдера

- До запуска helper: `encryption: "preferred"` без `encryptionConsent` → `consent_required/encryption_consent`; имя с одиночным
  суррогатом → `unsupported/name_not_representable` (запросов к серверу и самого helper нет).
- Возможности записи — только из пробы профиля (`writeAccess`): без неё `list`, `stat`, `read`, `seek`. Проба
  (`probeWrite`, только по `profile_test` владельца): создать без замены на существующее имя должно быть отказано при
  неизменном содержимом, замена — состояться; имена проб пишутся до первого запроса (`onMark`); убираются только свои, неубранное
  возвращается путём.
- Запись — temp рядом с целью, публикация — `FileRenameInformation` на открытом дескрипторе: без замены атомарна
  (`already_exists`), с заменой — `replace_if_exists`. Время источника ставится на temp до rename (`keepsCopyTime`).
- Окна, которые остаются: `expect` у `remove` и `expectTarget` у `rename`/`commit` проверяются `stat` непосредственно перед запросом
  (условного rename в SMB нет). Сравнения версий — только `proof.ts` (`identityProven`); `read` с `expect` сверяет запись до и
  после чтения и не отдаёт байты другой версии.
- Запрос, отправленный без ответа (helper потерян, таймаут, обрыв транспорта): мутация → `outcome_unknown`, без повтора; чтение
  повторяется один раз на новом helper (новое соединение, новое чтение секрета у Vault).
- `abort` записи убирает temp по имени, если дескриптор погиб вместе с helper.
- Синхронизация читает только то, что должна: пара, равная по размеру и времени (время копии сохраняется, точность `ns`), даёт 0
  чтений (стенд-тест); решение «сомнительна» — ядро S27.

## Ревью `build.rs` по итоговому `Cargo.lock`

В `Cargo.lock` 301 пакет, `build.rs` у 41; на `aarch64-apple-darwin` исполняются 22: `async-dnssd`, `binrw`, `binrw_derive`,
`curve25519-dalek`, `generic-array`, `getrandom` 0.3.4 и 0.4.3, `icu_normalizer_data`, `icu_properties_data`, `libc`,
`num-bigint`, `num-traits`, `proc-macro2`, `quote`, `radium`, `serde`, `serde_core`, `serde_json`, `syn` 1.0, `thiserror`,
`zerocopy`, `zmij`. Остальные 19 (в том числе `ring`, `rustls`, `quinn*`, `wasm-bindgen*`, `windows_*`, `winapi*`,
`wit-bindgen`, `httparse`) в сборку этого бинаря не входят.

Метод: все 41 `build.rs` просмотрены поиском по `Command`, `std::process`, `std::net`, `TcpStream`, `reqwest`, `curl`,
`http(s)://`, `fs::write|create|remove`, `cc::Build`, `bindgen`, `pkg_config`, `rustc-link-*`; `async-dnssd`, `binrw`,
`curve25519-dalek` (начало), `generic-array`, `getrandom` 0.4.3, `icu_*_data`, `num-bigint` (запись), `num-traits` прочитаны
целиком или в нужной части. Итог:

- Сети нет ни в одном. Запись вне `OUT_DIR` нет ни в одном (`num-bigint` пишет `radix_bases.rs` в `OUT_DIR`, `serde*` и
  `thiserror` — `private.rs` в `OUT_DIR`).
- `Command::new` — `rustc --version` (или `$RUSTC_WRAPPER`) для флагов `cfg`: `binrw*`, `getrandom` 0.3, `libc`, `proc-macro2`,
  `quote`, `serde*`, `syn`, `thiserror`, `zerocopy`, `zmij`; `libc` ещё вызывает `freebsd-version` и `emcc` только для целей
  FreeBSD и Emscripten. `autocfg`/`version_check` (`num-traits`, `generic-array`, `radium`) компилируют пробные фрагменты в
  `OUT_DIR`.
- Остальные только печатают `cargo:rustc-cfg`/`rerun-if-*`: `curve25519-dalek` (разрядность), `getrandom` 0.4.3 (msan),
  `icu_*_data`, `serde_json`.
- `async-dnssd` на macOS не делает ничего (`pkg-config` и `dnssd` — только для прочих unix и Windows); бинарь линкуется с
  `libSystem` и `libiconv`.
- Подробно целиком не читались: `proc-macro2`, `zerocopy`, `libc`, `radium`, `serde*`, `thiserror`, `syn` 1.0, `quote`, `zmij`
  (поиск паттернов; все — стандартные скрипты своих проектов).

## Запуск проверок

```sh
cd plugins/commander
npm run check                                   # юнит-тесты (без Docker): smb-helper.test.ts, smb-provider.test.ts, smb-names.test.ts
(cd smb-helper && cargo test --locked)          # юнит-тесты helper (имена, время, конфигурация, ошибки)
npm run build:smb-helper                        # воспроизводимая сборка: bin/commander-smb-helper + bin/SHA256SUMS
bash scripts/test-build-smb-helper.sh           # две изолированные сборки → одна сумма (сеть закрыта после fetch)
COMMANDER_STAND=smb npx vitest run --project stand   # стенд Samba в Docker (127.0.0.1), нужен Docker; helper — bin/ или COMMANDER_SMB_HELPER=debug
```

## Repair по ревью (astra + opus, 2026-11-29)

| № | Что | Где |
|---|---|---|
| 1 | Проба убирает только свои объекты: имя пробы считается своим после собственного исключительного создания, убирается, пока в нём то, что мы записали; чужой файл на имени пробы или temp остаётся цел побайтно (`already_exists`); одно временное имя `<probeKey>.part`, обе метки пишутся до первого запроса, при `cleanup: left` второе имя — `ProbeOutcome.extraMarks` | `smb-provider.ts` `probeWrite`, `profile-ops.ts`, `connection-profile.ts` (`ProbeKey` принимает `.part`) |
| 2 | Сессия записи привязана к экземпляру helper: потерян или заменён — `write`/`commit` → `outcome_unknown`, на новый helper ничего не уходит (идентификаторы теперь ещё и различаются между процессами) | `callBound`, `smb-helper/src/server.rs` `fresh_wid` |
| 3 | `abort`: тем же helper — только `abort_write` (дескриптор — доказательство); без него — удаление по имени только для обычного файла не больше заявленного размера; любая ошибка или сомнение — файл остаётся, `outcome_unknown` | `openSession` |
| 4 | Решение владельца: `atomicReplace` у SMB не объявляется; замена со сверкой `expectTarget` «с окном» — только при `checkWindowConsent` в профиле (`unsupported/capability_atomicReplace` без него, 0 запросов); окно документировано в ADR §4 и матрице («с окном») | `connection-profile.ts` `writeAccess`, `capability-matrix.ts`, форма профиля |
| 5 | Ошибка `flush` перед публикацией — rename не делается, `outcome_unknown` | `server.rs` `flush_gate` (cargo-тест) |
| 6 | `keepsCopyTime` — из свежей пробы (`WriteAccess.keepsTime`) | `smb-provider.ts` |
| 7 | Клиент: данные только для чтения и не больше запрошенного, общий предел времени запроса (кадры его не продлевают), `need_secret` один раз | `smb-helper.ts` |
| 8 | Подпись: режимы прокси «только ответы на файловые операции» и «байты подписи испорчены» → `signature_required`; ответы-ошибки без подписи — найдено, исправлено вендоренным патчем (`smb-helper/vendor/PATCHES.md`) | `tests/stands/smb` |
| 9 | DFS: слушатель на втором адресе машины, на который указывает DFS-ссылка, видит 0 соединений и 0 байт | `tests/stands/smb` |

## Круг 2 (ревью a4aa0b88)

| № | Что | Где |
|---|---|---|
| 1 | После потери helper `abort` temp по имени НЕ удаляет (доказательства владения нет): файл на месте → `outcome_unknown`, отсутствует → чистый abort; путь temp показывает очередь для неизвестного исхода copy/move на SMB (`smbTempHint`, `queue.tsx`) | `smb-provider.ts`, `ui/queue.tsx` |
| 2 | Неверный пароль снова `auth_failed`: при провале session setup статус ответа без подписи сообщается как раньше; ответ «успех» без защиты по-прежнему отказ | `vendor/smb/src/session/channel.rs`, стенд |
| 3 | Выбрано (а): неподписанный `SESSION_EXPIRED`/`USER_SESSION_DELETED` после setup — «соединение потеряно» (`ConnectionStopped`): чтение переподключается один раз, мутация → `outcome_unknown` без повтора; подделка такого ответа не меняет данных. Не проверено на Samba с реально истёкшей сессией (на стенде нет короткого таймаута) — тесты с подделанным ответом | `channel.rs`, `PATCHES.md`, стенд |
| 4 | Уборка пробы одним дескриптором: `claim` (чтение+удаление на одной ручке) → сравнение с записанным → `release{delete}`; ошибка close = не подтверждено → путь владельцу | `server.rs`, `smb-provider.ts` |
| 5 | Обе метки пробы резервируются до первого запроса (`ProfileChecker.probeNames`), снимаются по факту уборки; не хватает места → проба не стартует | `profile-ops.ts`, `protocol-registry.ts` |
| 6 | `abort_write`/`release` на неизвестный дескриптор и ошибка close после delete-on-close — `outcome_unknown`, не успех | `server.rs` (cargo-тесты) |
| 7 | Кадры data: только для ожидающего read, пустой кадр и лишние кадры — protocol_error | `smb-helper.ts` |

## Круг 3 (ревью 5401aaca)

| № | Что | Где |
|---|---|---|
| 1 | Метка `.part` держится, пока отсутствие файла не подтверждено stat: после потерянного ответа на open temp считается возможным, итог — в остатках; по имени он не удаляется | `smb-provider.ts` `probeWrite` |
| 2 | Уборка пробы: содержимое — случайный токен пробы (32 hex), сверка побайтово и целиком (размер с той же ручки, EOF доказан нулевым чтением), BOM-подмена и длинный файл с тем же началом не признаются; claim открывает файл с share «только чтение» для других (патч крейта `share_access`), стенд-тест: чужой remove/rename отказан до release | `server.rs` `claim`, `vendor/smb`, `smb-provider.ts` |
| 3 | Подписанные `SESSION_EXPIRED`/`USER_SESSION_DELETED` — тот же «потеряно соединение» (`connection_failed` без причины) | `errors.rs` |
| 4 | `ProbeOutcome.left` — точный список остатков (основное имя и `.part`); метка снимается у каждого имени, которого в списке нет; протокол без `probeNames` метит ровно `probeKey` (тест) | `profile-ops.ts` |
