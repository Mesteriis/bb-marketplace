# S24 — профили подключений: заметки исполнителя

Спецификация среза — задача 5 в [`../plans/stage-2b.md`](../plans/stage-2b.md) и [ADR 0003](../adr/0003-stage-2b-providers.md). Здесь только то, чего нет в них.

## Что где лежит

| Что | Файл |
|---|---|
| Схемы профиля, дайджест адресата, ссылка и конверт секрета, права записи по пробе | `src/core/connection-profile.ts` |
| SQLite: профили, метка пробы, `credential_deletions` (миграция 11) | `src/adapters/bb/profile-store-sqlite.ts`, `migrations.ts` |
| Клиент Credential Vault | `src/adapters/bb/vault-client.ts` |
| Операции владельца, шлюз планов, очистка намерений | `src/adapters/bb/profile-ops.ts` |
| Гранты: отзыв по endpoint, исключение для `endpoint: "*"` | `src/adapters/bb/agent-grants.ts` |
| RPC `profile_*` | `src/core/wire/rpc.ts`, `src/adapters/bb/rpc-handlers.ts`, `server.ts` |
| UI | `src/ui/profiles.tsx`, `profile-form.tsx`, `profile-dialogs.tsx`, `profile-ui.tsx`, `endpoint-picker.tsx`, `profiles.css` |
| Снимки | `docs/design/stage-2b/impl/`, скрипт `scripts/profiles-shots.mjs` |

## Как устроена смена адресата

Дайджест адресата — SHA-256 от `[протокол, host в нижнем регистре, порт, бакет | share | корень]`. При смене:

1. `agent-grants.revokeEndpoint(endpoint)` — снимает явные гранты и запоминает, что каждая строка `"*"` не действует на этот endpoint, пока владелец не выдаст эту же строку заново;
2. в одной транзакции профиль переписывается с `secretRef: null`, в `credential_deletions` ложится старая ссылка, ставится время смены (`retargeted_at`);
3. работающие задания на endpoint получают запрос отмены;
4. `profiles.gate(plan)` отказывает планам, созданным не позже времени смены (`changed_since_plan`), и планам на удалённый профиль (`not_found`). Вызывается в `plan_run`, `plan_approve` и перед `revalidate` раннера.

## Проверка «пишет ли BB тела RPC `profile_set_secret` в журналы» — на живом BB

В тестах проверен весь путь внутри Commander. Журналы самого BB без живого BB не проверить, а чтение журналов владельца без его слова запрещено. Метод:

1. Поставить сборку в BB владельца **с его «да»**, в профиль-пустышку на локальном стенде (MinIO в Docker, адрес `127.0.0.1`).
2. Ввести синтетическое значение `s3cr3t-fixture-<случайный суффикс>` через форму «Ввести секрет».
3. Найти это значение во всех файлах журналов BB и Commander (`grep -r` по каталогу данных BB и по системному журналу процесса BB) и в `~/.bb` Commander (SQLite и `kv`).
4. Ожидание: значение не найдено нигде, кроме записи Credential Vault (она зашифрована, строка не ищется). Любая находка — дефект: тела RPC `profile_set_secret` нужно исключить из журналов в BB или перенести ввод на другой канал.
5. Удалить пробный профиль и убедиться, что запись Vault удалена (`credential_deletions` пуста).

До проверки остаточный риск записан в ADR 0003 и `docs/security.md`.
