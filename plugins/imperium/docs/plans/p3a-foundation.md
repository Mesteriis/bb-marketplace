# План P3A. Основание: каркас, домен, хранение, журнал, i18n

Статус: проект на ревью. Этап ТЗ: P3. Соглашения, ворота G1–G4, команды, владельцы общих файлов, диапазоны миграций — `README.md` (раздел 2). Задачи нумеруются `P3A-NN`.
Основание: ADR-0001, ADR-0002, ADR-0007, `data-schema.md`, контракты C-DOM-1, C-STO-1, C-EVT-1, C-OUT-1 (часть хранения), C-BND-1, C-I18-1.
Пакет не вызывает BB: тестируется без стенда. Реализация порта `SqlPort` поверх `bb.storage.database()` — в `P3C-04`; здесь тесты идут через `tests/support/sqlite-port.ts` (devDependency `better-sqlite3`, как у `plugins/taskboard`).

Область записи пакета (исключительная): `plugins/imperium/{package.json,package-lock.json,tsconfig.json,vitest.config.ts,vitest.live.config.ts,server.ts,app.tsx,LICENSE,README.md,PLUGIN_OVERVIEW.md,CHANGELOG.md,THIRD_PARTY_NOTICES.md,assets/}`, `plugins/imperium/src/core/{domain,storage,i18n}/`, `plugins/imperium/src/ui/i18n/`, `plugins/imperium/tests/{setup.ts,architecture.test.ts,support/}`, записи `imperium` в `.bb/plugins.json` и `marketplace.json`.

## P3A-01. Каркас плагина и манифесты

- **Результат:** устанавливаемый пустой по доменному поведению пакет `bb-plugin-imperium` с рабочими `npm run check` и `npm run build`; записи в каталогах репозитория; идентичность «Империум» / `imperium`.
- **Файлы:** перечень выше. `package.json`: `name: bb-plugin-imperium`, `bb.name: Империум`, `bb.server: ./server.ts`, `bb.app: ./app.tsx`, `engines.bb >=0.52.0`, `engines.bbPluginSdk >=0.6.255` (решение оркестратора D7: BB не ниже 0.52.0, SDK 0.6.255 проверен запуском зондом T009; Q-11 закрыт; ADR-0004 §4), `devDependencies["@get-bb/plugin-sdk"]: 0.6.255`; скрипты `build` (`bb plugin build`), `typecheck`, `test`, `check` (`typecheck && test`), `test:live` (`vitest run --config vitest.live.config.ts`). Версии прочих зависимостей — по `plugins/taskboard/package.json` на момент задачи; новые зависимости потом только через владельца файла (README §2.3).
- **Вход:** AGENTS.md репозитория; образец `plugins/taskboard` (структура, `tests/architecture.test.ts`, `vitest.config.ts`); `scripts/check-manifests.mjs`.
- **Выход:** C-BND-1 (каркас слоёв); `server.ts` — корень композиции, который только перечисляет регистрации пакетов из `src/composition/<пакет>.ts` (строка на пакет; сам не содержит логики); `app.tsx` — корень UI с `definePluginApp`, монтирует корневой компонент из `src/ui` (пакет P4).
- **Зависит от:** ничего (первая задача).
- **Проверки:** (1) `node scripts/check-manifests.mjs` из корня репозитория завершается кодом 0. (2) `tests/identity.test.ts`: литерал `Империум` в `bb.name`; `imperium` — производный ID из `name` (`bb-plugin-imperium` → `imperium`); подстрок `Guild`/`Гильдия` в `package.json`, `PLUGIN_OVERVIEW.md`, `src/**` — 0 (исключение: файл миграции прежней идентичности, пока его нет — список исключений пуст). (3) `npm run check` код 0, не менее 1 теста. (4) `npm run build` создаёт артефакт, команда в отчёте дословно. **Негативные (только реальные отказы `scripts/check-manifests.mjs`, проверяются на копии репозитория; каждый — код ≠ 0 и текст ошибки):** `bb.description` длиннее 140 символов (`keep it within 140`); `description` в `package.json` ≠ `bb.description` (`description must equal bb.description`); `displayName` в `marketplace.json` ≠ `bb.name` (`displayName must equal the plugin's bb.name`); `description` в `marketplace.json` ≠ `bb.description`; `license` ≠ `MIT`; `repository.directory` ≠ `plugins/imperium`; нет `engines.bb` или `engines.bbPluginSdk`; `bb.server` указывает на отсутствующий файл; `PLUGIN_OVERVIEW.md` содержит таблицу, заголовок `#`, изображение или не-https ссылку. Скрипт **не** сравнивает текст `PLUGIN_OVERVIEW.md` с `marketplace.json` — такой проверки нет и в плане её нет; согласованность «описывает текущее поведение» держится ревью (AGENTS.md репозитория).
- **Команда:** `cd plugins/imperium && npm run check && npm run build; cd ../.. && node scripts/check-manifests.mjs`
- **Ворота:** G1.
- **Интеграция:** первая ветка `imperium/integration`; остальные пакеты ветвятся только от неё после приёмки этой задачи.
- **Закрывает:** R01-01, R01-09, R24-01. Также по матрице: R01-10, R25-19.

## P3A-01b. Конфигурация компилятора ядра: `tsconfig.core.json`

- **Результат:** отдельная конфигурация компиляции `src/core/**` без типов Node и без браузерных глобалов: ядро не может использовать `process`, `fetch`, `setTimeout`, `Buffer`, `node:*` на уровне типов (ADR-0007 п.12; закрывает зонд ревью T046: `fetch` из ядра сейчас не ловится).
- **Файлы:** `tsconfig.core.json` (`include: ["src/core/**/*"]`, `compilerOptions.types: []`, `lib` — только `ES2023` без `DOM`), скрипт `typecheck:core` в `package.json`, включённый в `npm run check`; `tests/core-compiler.test.ts` (владелец P3A-01b, затем интегратор — README §2.3); `tests/identity.test.ts` — только литерал скриптов `typecheck:core` и `check` (следствие карточки; владелец P3A-01). **Состав конфигурации — литерал, закрепляется `toEqual` на весь разобранный JSON:** `include: ["src/core/**/*"]`, `exclude: ["src/core/**/*.test.ts"]` (тесты ядра проверяет основной `tsconfig.json`; нетестовый код ядра проверяется целиком, правило (г) P3A-02b запрещает нетестовому файлу импортировать тесты), `compilerOptions.types: []`, `lib: ["ES2023"]`, `noUncheckedSideEffectImports: true`, `skipLibCheck: true` (без него `zod` не компилируется: в его `.d.ts` есть глобальный `URL`; основной `tsconfig.json` по-прежнему проверяет `.d.ts`), **`paths` не нужен и не задаётся** (T055 M-1: `node:*` без `paths` даёт TS2307).
- **Вход:** ADR-0007 п.3, п.12; ревью T046 (§4: «глобалы `process`/`fetch` в core»).
- **Выход:** C-BND-1 (дополнение: компилятор ловит глобалы ядра); `npm run check` падает на глобале в ядре.
- **Зависит от:** P3A-01.
- **Проверки (литералы):** (1) Временное дерево с `src/core/domain/probe.ts`: `fetch("x")` → ошибка TS2304 (`Cannot find name 'fetch'`) под `tsconfig.core.json`; `process.env.X` → **TS2591** (при заданном `types: []`); `setTimeout(() => {}, 1)` → TS2304; `Buffer.from("x")` → **TS2591**; `import "node:fs"` и `import "fs"` → TS2307; `new URL("x")` в коде ядра → TS2304. **Зонды запускаются в среде проекта:** во временном дереве создаётся ссылка `node_modules` → `node_modules` корня плагина (иначе `types: []`/`paths` ничего не доказывают и `zod` не разрешается); без установленного `node_modules` тест **падает** с сообщением «установите зависимости», а не пропускается молча. **Позитивные зонды (законный код ядра, код 0):** `import { z } from "zod"`, `Intl.NumberFormat("ru-RU")`, `Intl.PluralRules("ru")`, `Array.prototype.findLast`. (2) Чистый доменный файл (без глобалов) компилируется с кодом 0. (3) `tsconfig.core.json` содержит `types: []` и не содержит `DOM` в `lib` (литерал `toEqual` на разобранном JSON). (4) `npm run check` включает `typecheck:core`. (5) Директивы `/// <reference types="node" />` и `/// <reference lib="dom" />` компилятор **не отключает** — их запрещает правило (а) теста границ (P3A-02b, п.1 проверок); здесь известный обход фиксируется комментарием со ссылкой на это правило. **Негативные:** слабление `types`/`lib` ради прохождения правок — запрещено (как тест границ).
- **Решения T066 (ревью T063):** (M-3) `lib` основного `tsconfig.json` выравнивается до `ES2023` (одна строка, владелец P3A-01/интегратор), чтобы методы ES2023 в ядре не зависели от `@types/node`/DOM основной конфигурации; (M-5) `skipLibCheck: true` не проверяет `*.d.ts` в `src/core`, а `declare global`/`declare const` в `.ts` проходят при любом `skipLibCheck` — запрет `*.d.ts` и `declare global` в `src/core` не в этой карточке: вопрос Q-B1 (правило теста границ), до решения — ревью диффа; (M-6) методы ES2024+ (`Object.groupBy`, `Set.prototype.union`) в ядре недоступны (TS2550) — следствие литерала `ES2023`; при необходимости меняется карточка, не код.
- **Команда:** `cd plugins/imperium && npm run typecheck:core && npx vitest run tests/core-compiler.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-01, **до P3A-04 и P3C-02** (обязательное условие); не зависит от P3A-02b.
- **Закрывает:** R02-13.

## P3A-01c. Подъём `better-sqlite3` до 13.0.3 и фиксация версии Node (D34)

- **Результат:** тестовый движок выровнен с сервером BB (13.0.3), версия Node зафиксирована; закрыта заявка B2 и риск RK1 (чистая установка зависимостей), решение владельца D34: доступ к `registry.npmjs.org` **только интегратору** для этой операции.
- **Файлы:** `package.json` (`devDependencies.better-sqlite3: 13.0.3` точно, `engines.node`), `package-lock.json`, `.node-version` (литерал версии Node, на которой проведены серии), `docs/architecture/ADR-0002-storage-and-migrations.md` §5а (запись результата серии) — правка документа делает архитектор по отчёту.
- **Вход:** ADR-0002 §5а («условие пересмотра (T123)»); отчёты серий T109/T123; ledger B2, RK1.
- **Выход:** воспроизводимая установка: `npm ci` на чистом профиле даёт тот же `better_sqlite3.node` (sha256 в отчёте); `@types/better-sqlite3` совместим.
- **Зависит от:** P3A-01; для проверок — P3A-04 (контрактный набор порта) и P3A-02 (охрана нативных объектов).
- **Блокирует:** закрытие RK1 и ворота релиз-кандидата (A01, R24-02); прогон контрактного набора на 13.0.3 (ADR4:M-2(e), P3C-07); снятие «условия пересмотра» ADR-0002 §5а. Остальные задачи не блокирует (работают на 12.11.1 до подъёма).
- **Проверки (литералы):** (1) серия на 13.0.3 **обоих происхождений** бинарника (prebuild и сборка из исходников) под зафиксированной Node: `vitest` команда карточки P3A-04 ×20, параллельно ×20, `npm run check` ×5 — 0 падений, 0 аварийных завершений (SIGABRT), как в ADR-0002 §5а. (2) sha256 `better_sqlite3.node` до и после серии совпадают; значение записано в отчёт. (3) Без удержания нативных объектов (мутация «ворота открыты наружу», `storage-host-guard`) серия на 13.0.3 краснит — охрана чувствительна. (4) Условие пересмотра §5а: если на 13.0.3 хотя бы одно падение — решение (а) пересматривается (вариант (в) `node:sqlite` или иная фиксация), заявка архитектору; если 0 падений — запись в §5а «подтверждено на 13.0.3, Node X», пометка «12.11.1» снимается. (5) RK1: на чистом профиле с доступом к реестру `npm ci` и `npm run build` проходят; результат — в отчёт. (6) Сеть открывалась **только** интегратором и только для `registry.npmjs.org` (без остальных хостов); значения токенов и `.npmrc` в отчёт не попадают.
- **Кто проверяет:** интегратор выполняет подъём и пункты (1)–(2), (5); независимый QA-тред повторяет серию (1) на своей копии (G2); ревьюер проверяет diff `package.json`/lock-файла (только `better-sqlite3`, его зависимости и `.node-version`).
- **Команда:** `cd plugins/imperium && npm ci && npx vitest run src/core/storage tests/storage-host-guard.test.ts && npm run check`
- **Ворота:** G2.
- **Интеграция:** любым временем до релиз-кандидата и до P3C-07; не блокирует P3A-09/P3D-01.
- **Закрывает:** R24-01 (часть).

## P3A-01d. `check_plans.py` падает при повторном идентификаторе задачи

- **Результат:** сверка планов не пропускает два заголовка с одним ID (в `tasks[tid] = …` второй затирал первый: дубль P3A-01b, T354).
- **Файлы:** `plugins/imperium/docs/tools/check_plans.py`, `plugins/imperium/docs/tools/README.md`; **владелец — архитектор/планировщик** (инструменты документации), код проекта не затрагивается.
- **Вход:** замечание T354; текущий разбор заголовков (`HEAD`, цикл по `re.split`).
- **Выход:** `check_plans.py` печатает `duplicate task ids: <ID> (<файл>:<заголовок 1>, <файл>:<заголовок 2>)` и возвращает `1`.
- **Зависит от:** —
- **Проверки (литералы):** (1) два заголовка `## P3A-01b.` в одном или разных файлах → код возврата `1`, обе позиции в выводе; (2) чистые планы (текущие) → `0`, число задач прежнее; (3) тест `tools/check_plans_test.py` на двух временных каталогах (дубль и без дубля); (4) счёт задач совпадает с числом заголовков (`tasks == headings`).
- **Команда:** `python3 plugins/imperium/docs/tools/check_plans.py && python3 plugins/imperium/docs/tools/check_plans_test.py`
- **Ворота:** G1.
- **Интеграция:** отдельным коммитом документов; до следующего добавления карточек.
- **Закрывает:** — (инструмент проверки плана; строк матрицы не закрывает).

## P3A-02. Тест границ слоёв и графа модулей

- **Результат:** `tests/architecture.test.ts`, который падает при нарушении ADR-0001 (граф) и ADR-0007 (слои).
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts`.
- **Вход:** таблица зависимостей ADR-0001; правила слоёв `docs/architecture.md` репозитория (core импортирует только `zod` и себя; ui — `react`, core, vendored design system; adapters — что угодно).
- **Выход:** C-BND-1. Правило «тест не ослабляется» зафиксировано в README задачи как комментарий-контракт.
- **Зависит от:** P3A-01. **Доработка теста — P3A-02b** (правила (а)–(е) ниже; принять до P3A-04 и P3C-02).
- **Проверки (на фикстурах-деревьях, ожидаемые списки нарушений — литералы):** (1) `src/core/domain/a.ts` импортирует `../orchestration/b` → нарушение `domain → orchestration`. (2) `src/core/orchestration/x.ts` импортирует `@get-bb/plugin-sdk` → нарушение. (3) `node:fs` в `src/core` и `src/ui` → нарушение. (4) `src/ui/y.tsx` импортирует `src/adapters/bb/z` → нарушение; `src/ui/z.tsx` импортирует `../core/orchestration/queue` или `../core/storage/repo` → нарушение (`ui` → только `domain`, `application`, `i18n`, ADR-0001 «Слои вне графа ядра»); `src/ui/ok.tsx` импортирует `../core/i18n/keys` → 0. (5) Значимый (не `import type`) импорт `better-sqlite3`/`node:sqlite` в любом файле `src/**` → нарушение; `import type` допустим в `src/adapters/bb` (как в `plugins/taskboard`); в `tests/support/**` драйвер разрешён (`sqlite-port.ts`). Правило: код плагина не открывает свою БД иначе чем `bb.storage.database()`. (6) **Заменено C-BND-1 версии 2** (ADR-0007 §3 п.4, карточка P3A-02b): методы порта называются `spawnThread`/`sendToThread`/`sendToNode`; хостовая цепочка `….threads.spawn|send` допустима только в `threads.ts` и `threads.test.ts`; несвязанные `.spawn(`/`.send(` не затрагиваются, ожидания ниже про «голый» `.spawn(` и `obj["spawn"]` **не действуют** — проверки этого пункта выполняет P3A-02b. Историческая формулировка: единый драйвер (R11, ADR-0003 §2, ADR-0007 §3.4): вызов мутирующих методов порта потоков (`spawn`, `send`) допустим только в `src/core/orchestration/**`. Единственное исключение — файл адаптера, реализующий `ThreadsPort`: **`src/adapters/bb/threads.ts`** (P3C-02), где вызываются хостовые `bb.sdk.threads.spawn`/`send`; исключение — **точный путь файла**, не каталог. Тот же вызов в любом другом файле `src/**` → нарушение, включая обходы (`obj["spawn"](…)`, деструктуризация `{ spawn }`). `spawn` из `node:child_process` правилом не считается; `child_process` допустим только в файлах адаптера, перечисленных литералом в тесте (сейчас `src/adapters/bb/mcp-stdio.ts`). Проверки: `.spawn(` в `src/core/planning/s.ts` → нарушение; в `src/adapters/bb/cli/c.ts` → нарушение; в `src/adapters/bb/threads.ts` → 0; в `src/adapters/bb/threads-helper.ts` → нарушение; `t["spawn"]({})` в `src/core/planning` → нарушение; `child_process.spawn` в `src/adapters/bb/mcp-stdio.ts` → 0 по правилу единого драйвера. (7) `src/core/federation` импортирует `src/core/orchestration` напрямую → нарушение (только порт `AssignmentInbox`). (8) Файл `src/foo/x.ts` → `layer: unknown zone`; `src/composition/x.ts` с импортом `src/ui` → нарушение, с `if` → нарушение, с регистрациями → 0. (9) В тесте **литералом** (`toEqual`) закреплены граф рёбер ядра (машинно-читаемая форма ADR-0001), `CORE_PACKAGES`, `UI_PACKAGES`, `SQLITE_DRIVERS` и список файлов `child_process`; негативная фикстура на ребро вне таблицы (`planning → orchestration`). **Позитивный:** корректное дерево с каждым разрешённым ребром ADR-0001 → 0 нарушений. Тест на реальном `src/` в этот момент проходит (дерево почти пустое). **Единые правила T032 (ADR-0007 §2, §3, п.4, п.6, п.9–п.12; проверяет P3A-02b):** (а) в `src/` запрещены `eval`, `new Function`, `require` как значение, `module.require`, `createRequire`, `import.meta.resolve`, `import.meta.glob`, `/// <reference path|types|lib|no-default-lib>` (любая директива `/// <reference …>`); вычисляемый спецификатор импорта — нарушение; (б) косвенные формы хостового `spawn`/`send` (присваивание метода, `.call`, `.apply`, `.bind`, вычисляемый ключ) вне `src/adapters/bb/threads.ts` — нарушение; несвязанный `.send(` и `threads.test.ts` — не нарушение; (в) в `src/` допустимы `.ts`, `.tsx` и `NON_CODE_FILE_TYPES` (`.json .css .svg .gitkeep`); прочее — `unknown file type`; (г) `vitest` и `fast-check` — только в файлах `*.test.*` внутри `src`; (д) `*.test.*` в `src` может импортировать `tests/support/**`; (е) `src/composition` не импортирует `node:*`, SQLite, `child_process`, из `@get-bb/*` — только `import type` (ADR-0007 §3 п.3 главнее); корневые `server.ts`/`app.tsx` сканируются. Это условия P3A-02b; в P3A-02 они не проверяются, и тест P3A-02 до приёмки P3A-02b не считается закрывающим R02-09…R02-12, R11-22.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-01; все последующие пакеты обязаны не ослаблять тест (проверяется ревью diff на `tests/architecture.test.ts`).
- **Закрывает:** R02-01, R02-04, R01-03, R11-11. Также по матрице: R25-15.

## P3A-02b. Доработка теста границ: запрещённые конструкции, типы файлов, тестовые инструменты, composition

- **Результат:** `tests/architecture.test.ts` и `tests/support/arch-fixtures.ts` доработаны под единые правила (а)–(е) T032 и остаток ревью P3A-02 (N-1…N-8, F1–F7 QA).
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же два файла, что у P3A-02; других владельцев нет).
- **Вход:** ADR-0007 §2, §3 п.3–п.4, п.6, п.9–п.12; ADR-0001 (17 модулей ядра); `architecture/review-response.md` §T032; ревью T027 (N-1…N-8) и QA T024.
- **Выход:** C-BND-1 версия 2. Литералы (`toEqual`) для `TEST_TOOL_PACKAGES` (`vitest`, `fast-check`), `NON_CODE_FILE_TYPES`, `SQLITE_DRIVERS`, списка файлов `child_process` и списка файлов хостового `spawn`/`send`.
- **Зависит от:** P3A-02.
- **Проверки (на фикстурах-деревьях, ожидаемые списки нарушений — литералы):** (1) Каждая конструкция (а) в `src/core/domain/x.ts` — нарушение, включая фикстуры `/// <reference types="node" />`, `/// <reference lib="dom" />`, `/// <reference path="x.d.ts" />` и `/// <reference no-default-lib="true" />` (литералы `toEqual`); `import(name)` с вычисляемым спецификатором — нарушение. (2) **Литерал мутирующих методов порта** (`toEqual`): `spawnThread`, `sendToThread`, `stopThread`, `archiveThread`, `sendToNode` (ADR-0007 п.4 (i)); вызов каждого вне `orchestration` и `threads.test.ts` — нарушение. Косвенные формы (б): `const s = bb.sdk.threads.spawn`, `bb.sdk.threads.spawn.call(…)`, `.apply`, `.bind`, `bb.sdk.threads["spawn"]`, `bb.sdk.threads[k]`, а также `const s = t.spawnThread`, `t.spawnThread.call(…)`, `t["spawnThread"]` (ключ сворачивается в имя порта) в `src/core/planning` и `src/adapters/bb/cli/c.ts` — нарушение (ожидания — **литеральные строки** `toEqual`, не `toMatch`/`toContain`); `const { threads } = deps; threads.spawnThread({})` в `src/core/orchestration` → 0; `const t = bb.sdk.threads` в `src/core/planning` и `src/adapters/bb/a.ts` → нарушение; `x[k]` на постороннем объекте → 0 (остаток, ADR-0007 п.4 (iii)); в `src/adapters/bb/threads.ts` и `threads.test.ts` — 0; `socket.send(x)` в `src/adapters/bb/ws.ts` — 0. (3) Тип файла (в): `src/core/domain/x.mjs`, `x.js`, `x.node` — `unknown file type`; `src/core/domain/.gitkeep` и `x.json` — 0. (4) Тестовые инструменты (г): `vitest`/`fast-check` в `src/core/domain/a.ts` → нарушение; в `src/core/domain/a.test.ts` → 0; нетестовый файл импортирует `a.test.ts` → нарушение; `vi.mock("…")`, `vi.importActual(…)` считаются импортами. (5) Помощники (д): `src/core/domain/a.test.ts` импортирует `../../../tests/support/fake-bb` → 0; нетестовый файл — нарушение. (6) N-6: фикстуры с `"child_process"` вне `src/adapters/bb/mcp-stdio.ts` и вне `src/composition/do.ts` → нарушение. (7) N-7/N-8: корневые `server.ts`/`app.tsx` сканируются: `node:fs` в корневом `app.tsx` → нарушение, значимый `@get-bb/plugin-sdk` (не `/app`) в `app.tsx` → нарушение, `@get-bb/plugin-sdk/app` → 0, `node:fs` в `server.ts` → нарушение, `for…of` над регистрациями в `server.ts` → 0 (литерал ADR-0007 п.11); `dangerouslySetInnerHTML` в `src/ui/x.tsx` → нарушение; `const e = eval`, `(0, eval)('1')`, `Reflect.construct(Function, [...])` → нарушение; `src/foo/x.json` → `unknown zone`; `.DS_Store` в реальном дереве пропускается по `OS_JUNK_FILES` (литерал `toEqual`); фикстура «легитимный код P3A-03» использует имена `spawnThread`/`sendToThread`/`sendToNode`; `src/composition/x.ts` с `node:fs` → нарушение, `import type` из `@get-bb/plugin-sdk` → 0, значимый → нарушение; механический список управляющих конструкций composition (`if`/`for`/`while`/`do`/`switch`/`try`/`?:`). (8) F1: мутация «снять признак `isTest`» → фикстура `vitest` в нетестовом файле остаётся нарушением. (9) Литералы `toEqual` закрепляют `TEST_TOOL_PACKAGES`, `NON_CODE_FILE_TYPES`, `SQLITE_DRIVERS` (better-sqlite3, node:sqlite, sqlite3, bun:sqlite, sql.js), список файлов `child_process`, список файлов хостового `spawn`/`send`, `OS_JUNK_FILES`. **Позитивный:** корректное дерево с каждым разрешённым ребром → 0 нарушений; реальный `src/` проходит.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-02, до P3A-04 и P3C-02; отдельный `tsconfig.core.json` без `types: ["node"]` — карточка **P3A-01b** (ADR-0007 п.12), не этой карточки.
- **Закрывает:** R02-09, R02-10, R02-11, R02-12, R11-22. Также по матрице: R01-03, R02-01, R02-04, R11-11, R25-15.

## P3A-02c. Доработка теста границ: остаток N1 (деструктуризация, `.constructor`, `dlopen`, директивы, `*.d.ts`)

- **Результат:** `tests/architecture.test.ts` и `tests/support/arch-fixtures.ts` ловят **закрытый конечный список** обходов, оставшихся после P3A-02b (ревью T046, N1; T063, M-5). **Запущена как обратимый шаг по решению оркестратора D19**; окончательный выбор между закрытием остатка задачей и сужением формулировки ADR-0007 п.6 («в любой форме») остаётся за владельцем (Q-B1). Формулировка п.6 **не менялась**.
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же два файла, что у P3A-02 и P3A-02b; других владельцев нет).
- **Вход:** ADR-0007 п.6, п.12; `open-questions.md` Q-B1; ревью T046 (N1, зонды `probe/probe.out`, `probe2.out`), T063 (M-5).
- **Выход:** C-BND-1 версия 2 (дополнение списка нарушений без смены правил). Закрытый список (ничего сверх него не проверяется и не обещается): (1) **деструктуризация** запрещённых свойств из `globalThis`/`global`/`self`/`window`/`process`/`module`/`import.meta` — ключи `eval`, `Function`, `require`, `getBuiltinModule`, `binding`, `mainModule`, `dlopen`, `resolve`, `glob`, `globEager` (и вложенные шаблоны, и переименование `{ getBuiltinModule: g }`); (2) вызов `….constructor(…)` с аргументами и цепочка `.constructor.constructor` → `dynamic-code`; (3) `process.dlopen` в любой записи; (4) **любая** директива `/// <reference …>` в `src/**` (`path`, `types`, `lib`, `no-default-lib`) — повторная фиксация правила (а) с фикстурами, если P3A-02b их не покрыла; (5) файлы `*.d.ts` и операторы **`declare const`/`declare let`/`declare var`/`declare function`** и **`declare global`** в `src/core` → нарушение (`declare namespace|class|enum|module` — предел, ADR-0007 п.13) (`skipLibCheck: true` их не проверяет, P3A-01b M-5).
- **Зависит от:** P3A-02b. Принять **до P3A-04 и P3C-02** (как P3A-02b, Q-B1 вариант A).
- **Проверки (на фикстурах-деревьях, ожидаемые списки нарушений — литералы `toEqual`):** (1) `const { getBuiltinModule: g } = process`, `const { eval: e } = globalThis`, `const { Function: F } = globalThis`, `const { require: r } = module`, `const { require: r } = globalThis`, `const { binding } = process`, `const { mainModule } = process`, `const { resolve } = import.meta`, вложенный `const { process: { getBuiltinModule: g } } = globalThis` в `src/core/domain/x.ts` → по нарушению на каждую; тот же код с безобидным ключом (`const { name } = process`) и деструктуризация из несвязанного объекта (`const { eval: e } = options`) → 0. (2) `(()=>{}).constructor("return 1")()`, `[].constructor.constructor("x")` → нарушение; `class A { constructor() {} }` и `new Foo()` → 0. (3) `process.dlopen(m, "x")`, `const d = process.dlopen` → нарушение. (4) Фикстуры `/// <reference types="node" />`, `/// <reference lib="dom" />`, `/// <reference path="x.d.ts" />`, `/// <reference no-default-lib="true" />` в `src/core/domain/x.ts` и `src/ui/y.tsx` → нарушение. (5) `src/core/domain/x.d.ts` → нарушение (тип файла `.d.ts` в ядре); `declare global { var fetch: unknown }` и `declare const process: unknown` в `src/core/domain/x.ts` → нарушение; тот же код в `src/adapters/bb/x.ts` → 0. (6) Позитив: реальный `src/` проходит; литерал списка запрещённых ключей закреплён `toEqual`. **Негативный:** слабление любого пункта списка ради прохождения — запрещено.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-02b, до P3A-04 и P3C-02; если владелец выберет сужение п.6 (Q-B1 вариант B), карточка снимается, а проверенные части (4) и (5) остаются как фикстуры.
- **Закрывает:** R02-09 (остаток), R02-14. Также по матрице: R02-04.

## P3A-02d. Доработка теста границ: `stopThread` и `archiveThread` в литерале мутирующих методов

- **Результат:** `tests/architecture.test.ts` и `tests/support/arch-fixtures.ts` включают `stopThread` и `archiveThread` в литерал мутирующих методов порта (`PORT_METHODS`), как записано в ADR-0007 §3.4(i); ревью P3C-02 (T105, R7): правило записано, но не охраняется.
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же два файла, что у P3A-02/02b/02c).
- **Вход:** ADR-0007 §3 п.4 (i); ревью T105 R7; P3A-02b (2) (литерал мутирующих методов).
- **Выход:** C-BND-1 версия 2 (дополнение литерала без смены правил). Литерал `PORT_METHODS` (`toEqual`): `spawnThread`, `sendToThread`, `stopThread`, `archiveThread`, `sendToNode`.
- **Зависит от:** P3A-02b.
- **Проверки (на фикстурах-деревьях, ожидаемые списки нарушений — литералы):** (1) литерал `PORT_METHODS` равен пяти именам. (2) Вызов `stopThread(...)`, `archiveThread(...)` в `src/core/planning/s.ts`, `src/core/federation/f.ts`, `src/adapters/bb/cli/c.ts` → нарушение `single-driver`; в `src/core/orchestration/o.ts` и `src/adapters/bb/threads.test.ts` → 0. (3) Косвенные формы (присваивание метода, `.call`, `.apply`, `.bind`, ключ-литерал) для обоих имён → нарушение вне orchestration. (4) Реализация метода в `src/adapters/bb/threads.ts` (объявление, не вызов) → 0. (5) Реальный `src/` проходит.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** принять **до P3D-01** (P3D-01 зависит от этой карточки).
- **Закрывает:** R11-26. Также по матрице: R11-22.

## P3A-02e. Доработка теста границ: `stop` и `archive` в перечне хостовых методов

- **Результат:** `tests/architecture.test.ts` и `tests/support/arch-fixtures.ts` охраняют хостовую цепочку `….threads.stop` и `….threads.archive` так же, как `spawn`/`send`: допустима только в `src/adapters/bb/threads.ts` и `src/adapters/bb/threads.test.ts` (ADR-0007 §3.4(ii)); ревью P3A-02d (T119, F1).
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же файлы, что у P3A-02/02b/02c/02d).
- **Вход:** ADR-0007 §3.4(ii) (T123); ревью T119 F1.
- **Выход:** C-BND-1 версия 2 (дополнение литерала). `HOST_METHODS` (`toEqual`): `spawn`, `send`, `stop`, `archive`.
- **Зависит от:** P3A-02d.
- **Проверки (на фикстурах-деревьях, ожидаемые списки нарушений — литералы):** (1) литерал `HOST_METHODS` равен четырём именам. (2) `bb.sdk.threads.stop({threadId:"x"})` и `bb.sdk.threads.archive({threadId:"x"})` в `src/core/planning/x.ts` и `src/adapters/bb/cli/c.ts` → нарушение `single-driver`; в `src/adapters/bb/threads.ts` и `src/adapters/bb/threads.test.ts` → 0. (3) Косвенные формы для обоих имён (`["stop"]`, ключ через `const`, `.call`, `.apply`, `.bind`, присваивание, деструктуризация `{ stop } = bb.sdk.threads`) → нарушение вне двух файлов. (4) Несвязанный `.stop()`/`.archive()` на постороннем объекте (`timer.stop()`, `zip.archive()`) → 0. (5) Реальный `src/` проходит. Голый вызов без получателя — предел (ADR-0007 п.13, O-1), не требуется.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** принять **до P3D-01** (P3D-01 зависит от этой карточки).
- **Закрывает:** R11-27. Также по матрице: R11-22.

## P3A-02f. Доработка теста границ: фикстура цепочки `threads` без `sdk` (и условная часть по Q-20)

- **Результат:** тест границ закрепляет литеральной фикстурой поведение ADR-0007 §3.4(ii): цепочка `….threads.stop|archive|spawn|send` — нарушение при любом получателе с сегментом `threads` (RV-03, T132); условная часть вынесена в P3A-02g (решение владельца D33, вариант (1)) по Q-20.
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же файлы, что у P3A-02…02e).
- **Вход:** ADR-0007 §3.4(ii), п.13; ревью T132 (RV-03, RV-04); `open-questions.md` Q-20.
- **Выход:** C-BND-1 версия 2.
- **Зависит от:** P3A-02e.
- **Проверки (литералы):** (1) **безусловная:** `deps.threads.stop({})` в `src/core/orchestration/o.ts` и `state.threads.archive()` в `src/ui/u.tsx` → нарушение `single-driver`; `deps.threads.get({})`, `timer.stop()` → 0. (2) условная часть — отдельная карточка P3A-02g (D33).
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3A-02e; безусловная часть — до P3D-01 (P3D-01 зависит), условная — P3A-02g (D33).
- **Закрывает:** R11-28. Также по матрице: R11-27.

## P3A-02g. Доработка теста границ: хостовый объект потоков, переданный значением (D33)

- **Результат:** тест границ ловит передачу хостового объекта потоков **значением** (решение владельца D33, вариант (1) Q-20); срок — **до P3D-01** (R11, второй драйвер исполнения).
- **Файлы:** `tests/architecture.test.ts`, `tests/support/arch-fixtures.ts` (те же файлы, что у P3A-02…02f); правило — ADR-0007 п.4 (iii).
- **Вход:** ADR-0007 п.4 (ii), п.13; `open-questions.md` Q-20 (закрыт); ревью T046 N3, T132.
- **Выход:** C-BND-1 версия 3 (новое правило «значение `….sdk.threads` вне двух файлов»).
- **Зависит от:** P3A-02f.
- **Правило (литерал):** любая ссылка-**значение** на `<выражение>.sdk.threads` (и на любой алиас цепочки `…threads`, полученный из `sdk`) вне двух файлов (`src/adapters/bb/threads.ts` и `threads.test.ts`) — нарушение `single-driver`. Допустимо только как получатель **неизменяющего** вызова метода чтения (`.get`, `.list`, `.listEvents`, … из перечня `ThreadsPort` чтения) в адаптерах; `composition` передаёт адаптеру `bb` целиком.
- **Фикстуры нарушения (каждая — отдельный тест, ожидание `single-driver`):** (1) `new Planner({ t: bb.sdk.threads })`; (2) `use(bb.sdk.threads)`; (3) `const o = { ...bb.sdk.threads }`; (4) `return bb.sdk.threads`; (5) `const t = ok ? bb.sdk.threads : null`; (6) `Reflect.get(bb.sdk.threads, "stop")`; (7) `const a = [bb.sdk.threads]`; (8) `const { stop } = bb.sdk.threads`; (9) `const o = { threads: bb.sdk.threads }` (shorthand и именованное свойство); (10) `x.t = bb.sdk.threads`; (11) `f(...[bb.sdk.threads])`; (12) строковый доступ `bb.sdk["threads"]` как значение.
- **Фикстуры допустимого (0 нарушений):** (13) `bb.sdk.threads.get({id})` в `src/adapters/bb/events.ts`; (14) `bb.sdk.threads.list()` в адаптере чтения; (15) те же формы (1)–(12) в `src/adapters/bb/threads.ts` и `threads.test.ts`; (16) `bb` целиком в параметре функции композиции (`registerX(bb)`).
- **Проверки:** (1) все фикстуры (1)–(12) красные, (13)–(16) зелёные; (2) мутация «правило снято» краснит не менее 12 тестов; (3) на реальных файлах репозитория нарушений 0.
- **Команда:** `cd plugins/imperium && npx vitest run tests/architecture.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3A-02f; до P3D-01. Пункт для ревью — README §2.7.
- **Закрывает:** R11-28 (часть).

## P3A-03. `domain`: словарь состояний, автоматы, инварианты

- **Результат:** чистый модуль без ввода-вывода: типы и `zod`-схемы сущностей, которыми владеет `domain` (`task`, `task_dependency`, `execution_attempt`, `assignment`, `handoff`) в объёме **всех** колонок `data-schema.md` §2–§3 (схемы остальных таблиц — модули-владельцы), единый машинный словарь §0, автоматы переходов по литералам §0a, доменные инварианты.
- **Файлы:** `src/core/domain/{ids.ts,bbref.ts,vocab.ts,machine.ts (обобщённый шаг автомата, вне публичного порта),task-machine.ts,attempt-machine.ts,assignment-machine.ts,handoff-machine.ts,dependencies.ts,invariants.ts,errors.ts,index.ts}` + `*.test.ts` рядом.
- **Вход:** `data-schema.md` §0, **§0a (источник таблиц переходов)**, §2, §3; ADR-0003 §5–§6 (fencing, переназначение); ADR-0006 §4 (разделение обязанностей).
- **Выход:** C-DOM-1 версия 1; публичный порт (все возвращают `Result`) — функции `transitionTask`, `transitionAttempt`, `transitionAssignment`, `transitionHandoff`, `validateDependencyEdge`, `canAccept`, `checkSingleOwner`, `compareFence`, `canReassignSideEffecting`, `validateTaskAvailability`, `isSuccess`, `legacyExecutionState`, `makeBBRef`, `encodeUlid`, `encodeUuidV7`, схемы сущностей (порт перечисляется в `index.ts` **явно**, без `export *`); результат — `Result` доменного типа с кодом ошибки.
- **Зависит от:** P3A-01, P3A-02.
- **Проверки:** (1) Литеральные таблицы допустимых переходов `task.phase`, `execution_state`, `assignment.state`, `handoff.state` записаны в тесте **из `data-schema.md §0a`** (не вычисляются из кода и не копируются из реализации); полный перебор всех пар (from,to) словаря: пара вне таблицы → `transition_denied`, из таблицы → успех (`fast-check` не нужен: область конечна). Обязательные пары §0a: `dispatching→stopped`, `running→stopped`, `unknown→dispatching`, `awaiting_input→unknown`, `lost→running`, `work→analysis`, `review→analysis`; запрещены: `finished→superseded`, `failed_agent→superseded`, `stopped→superseded`, `queued→unknown`, `review→ready`. Словари `TASK_AVAILABILITY`, `BLOCK_REASONS` (24), `EVIDENCE_LEVELS`, `EVIDENCE_RESULTS`, `EVENT_CONFIDENCE` закреплены литералами из §0; множества §0a.3 разбивают `BLOCK_REASONS` без пересечений; `validateTaskAvailability` — перебор пар по §0a.3. (2) Соответствие старых значений ADR-0003/0005 новому словарю: `created→queued`, `waiting→awaiting_input`, `stopping→stop_requested`, `succeeded→finished`, `abandoned→superseded` — 5 литеральных пар. (3) Цикл `A→B→C→A` отклонён с кодом `dependency_cycle` и путём `[A,B,C,A]`; ребро `A→A` — тот же код; ацикличное ребро принято. (4) `canAccept(author=u1, acceptor=u1)` → `self_acceptance_denied`; `acceptor=u2` → ok; сравнение по `identity`, не по названию роли: `author={id:u1,role:"Инквизиция"}`, `acceptor={id:u1,role:"Аналитик"}` → отклонено. (5) Второй живой `assignment` на задачу при `state∈{offered,accepted,active}` → `task_has_owner`. (6) `makeBBRef` без `nodeId` возвращает `invalid_bbref` (Result, не исключение); два `BBRef` с одним `localId` и разными `nodeId` не равны. (7) ULID: длина 26, алфавит Crockford, сортировка по времени (два ID с разницей 1 мс упорядочены); UUIDv7: 13-й полубайт `7`. (8) `fence` сравнивается числами: `(10,1) > (9,1)` истина (ошибка строкового сравнения из ADR-0003 §5 закрыта). (8а) **`encodeUlid`/`encodeUuidV7` возвращают `Result`**: `ms=-1`, `ms=2**48`, `ms=1.5`, 9 случайных байт → `{ok:false, error:{code:"invalid_id"}}`, исключения нет (C-DOM-1); корректный вход → `{ok:true, value}` с прежними литералами. (9) Схемы сущностей (`data-schema.md` §0a.6, включая п.5 — пустая строка в `parent_id` и иных необязательных ссылках отвергается, лишние ключи отвергаются): по каждой — позитивный тест на полную запись, негативный на значение вне словаря и на пропуск обязательной колонки; `TaskSchema` отвергает пару `(availability, block_reason)` вне §0a.3. **Негативные:** `accepted → work` запрещён; `archived`/`cancelled` не вычисляются как успех (`isSuccess(phase)` ложно).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/domain`
- **Ворота:** G1 (+ Opus-проверка таблиц переходов против `data-schema.md §0a`).
- **Интеграция:** первым после P3A-02; от него зависят P3A-04, P3B, P3D.
- **Версия контракта:** C-DOM-1 версия 1 — таблицы §0a; после приёмки — правило версий в `contracts.md`.
- **Закрывает:** R03-01…R03-04, R03-10, R04-04, R06-08 (машинный словарь).

## P3A-04. `storage`: порты, единица работы, миграция 0001, раннер

- **Результат:** порты `SqlPort`, `UnitOfWork`, определения миграций как данные, начальная миграция со всей схемой v1, безопасный режим при неизвестной версии схемы.
- **Файлы:** `src/core/storage/{sql-port.ts,unit-of-work.ts,migrate.ts,safe-mode.ts,migrations/0001-initial.ts,migrations/index.ts}` + тесты; `tests/support/sqlite-port.ts`; `migrations.lock` (корень плагина); `tests/support/sql-port-contract.ts`, `tests/sqlite-port-contract.test.ts` (контрактный набор порта, R-6), `tests/sqlite-port-guard.test.ts` (охрана ворот создания базы), `tests/unit-of-work-async.test.ts`, `tests/migrations-lock.test.ts` (сверка замка с `MIGRATIONS`, вне `src/core`: чтение файла там запрещено); правка схемы `execution_attempt` в `domain` (`ref_state`, `ref_note`, C-DOM-1 1.1).
- **Вход:** `data-schema.md` §1–§9; ADR-0002 §1–§3; миграции только вперёд (`bb.storage.migrate`, хост отвергает изменённый оператор — ADR-0004 B7, зонд T009 §3.3 п.8).
- **Выход:** C-STO-1 версия 1; **логические номера миграций** (ADR-0002 §3, README §2.4): `0001` — P3A; `0010–0099` — P3A (после выпуска); `0100–0199` — P3.1; `0200–0259` — P4/P5; `0300–0379` — P6A/P6B; `0400–0449` — P7; `0500–0549` — P8. **Индекс хоста = позиция оператора в массиве**, поэтому порядок выпущенных операторов замораживает файл `migrations.lock` (владелец — P3A-04; логические номера, число операторов и отпечаток текста FNV-1a 64 в порядке выпуска, коммитится с релизом); индекс `src/core/storage/migrations/index.ts` собирает `MIGRATIONS` из файлов пакетов-владельцев. Любая правка схемы вне `data-schema.md` — запрос архитектору (не молчаливое изменение).
- **Зависит от:** P3A-03, P3A-02b, P3A-02c, P3A-01b.
- **Проверки:** (1) Множество имён таблиц после `0001` равно списку из `data-schema.md §1–§8, §7a` (включая `host_environment`, `owner_credential`, `approval`, `approval_lockout`), записанному в тесте литералом (не читается из файла схемы). (2) Частичные уникальные индексы: вторая живая `assignment` на задачу — ошибка ограничения; второй `coordinator_session` с `state='active'` на кампанию — ошибка; `UNIQUE(task_id, attempt_no)`; `UNIQUE(source, source_key)` у `inbox`; `UNIQUE(cluster_id, key_fingerprint) WHERE admission IN ('admitted','draining')` у `cluster_node`. (3) Условное обновление: `UPDATE … WHERE id=? AND rev=?` с устаревшим `rev` возвращает 0 изменённых строк, `UnitOfWork` превращает это в `conflict`. (4) Раннер: изменённый текст применённого оператора → ошибка `migration_modified`; добавленная миграция `0002` применяется; повтор раннера — без изменений (идемпотентно). (5) `schema_version` в `meta` больше известной → безопасный режим `true`, записи отклоняются, чтение работает. (5а) Тест `migrations.lock`: состав `MIGRATIONS` = содержимое `migrations.lock` + новые операторы, упорядоченные по логическому номеру и добавленные **в конец**; вставка в середину, переупорядочение и повторное использование номера → тест падает. (6) Откат транзакции при исключении: после `throw` внутри `UnitOfWork` ни одна из двух записей (доменная и журнальная) не видна. **Негативные:** вставка `task` с `phase='done'` (вне словаря) → ошибка CHECK либо доменная; удаление строки `event` — ошибка (триггер, см. P3A-05).
- **Решения T087 (ревью T085):** (R-01) `0001` содержит `ref_state`/`ref_note` в `project_binding`, `coordinator_session`, `execution_attempt`, `remote_dispatch`, `evidence` (`data-schema.md` §«Соглашения»); `evidence` — пара `thread_node_id`/`thread_id`; (R-02) индексы — литерал `data-schema.md` §8а, имена из `sqlite_master` сверяются тестом; (R-03) версия схемы пишется последним оператором группы, обнаружение незавершённой миграции и безопасный режим `schema_too_new` — ADR-0002 §3, тест «сбой между применением и записью версии»; (R-04) `lease_owner` нет; (R-05) `context_bundle_item.version/commit/hash`; (R-09) `git_transport` nullable, `requirement` — частичный уникальный индекс; сквозной тест `meta.schema_version=99` → `UnitOfWork` отказывает (`safe_mode`); число операторов в `tests/migrations-lock.test.ts` — литерал, обновляется вместе с `0001` до выпуска.
- **Решения T106 (повторное ревью T100):** (N-04) для **каждой** миграции последний оператор — `schemaVersionStatement(def.version)`; правило замка `version_statement_missing` (`def.statements.at(-1)`), литеральный негативный тест; (N-02) читатель `read` закрывается по выходе (`TxClosedError`-подобная ошибка), `read(async …)` отвергается; тесты — сохранённый читатель после `read` не пишет (в том числе в безопасном режиме); (N-03) отклонённый асинхронный обработчик `run` не даёт необработанного отклонения (погасить promise и/или запретить thenable типом); (N-07) причина D1 в комментарии `sqlite-port.ts` — гипотеза, закрытие — повторный прогон QA (≥ 20 запусков) в его окружении; (N-08) переменная `expected` в `migrate.ts` убрана или связана с (б)/(в) ADR-0002 §3; (N-09) `schema.test.ts`: частичные индексы проверяются по `pragma_index_list.partial=1` литеральным списком; `src/composition/storage.ts` — P3C-04 (R-06(б)). Доработка до использования `UnitOfWork.read` потребителями (P3A-05, P3B).
- **Тестовый движок SQLite (T112, ADR-0002 §5а):** `better-sqlite3` остаётся движком тестов ядра; **`Database` создаётся только в одной функции-воротах, удерживающей базу и выражения до конца воркера** (сборка из исходников под Node 24.20.0 роняет процесс при GC любого нативного объекта, ревью T109); транзакции — `db.transaction`/проверка `inTransaction` (исходная ошибка не подменяется, P-02); контрактный набор `SqlPort`/`MigrationHost` (вложенный откат, откат внешней, `close()` при открытой транзакции, `SQLITE_READONLY`, `RAISE(ABORT)`, изменённый оператор) — параметризованная функция для P3C-04 (P-03); правило «один оператор — одна SQL-инструкция» (`multi_statement`, P-04); `schema.test.ts:419` — `toBe(0)` (P-09). **Заявка интегратору:** `devDependencies.better-sqlite3` → `13.0.3` (как на сервере BB) и lock; версия Node — `.node-version`/`engines.node` (P3A-01/P8-08). Отчёт G1 указывает `node -v`, версию и происхождение бинарника (sha256); QA — серия ≥ 20 на готовой сборке и на сборке из исходников. Закрытие D1 — только повторный прогон QA; серия на `e084499d` подтверждена на 12.11.1 — **после подъёма до 13.0.3 серия ≥ 20 повторяется на обоих происхождениях бинарника (готовая сборка и из исходников)**, условие пересмотра ADR-0002 §5а относится к этому прогону (T117 R-7). Доработка набора и порта — P3A-04b (до P3C-04).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage tests/migrations-lock.test.ts tests/sqlite-port-guard.test.ts tests/unit-of-work-async.test.ts tests/sqlite-port-contract.test.ts`
- **Ворота:** G1 (+ контрактный прогон `M-1` ADR-0004 §5 на стенде — в P3C-07).
- **Интеграция:** после P3A-03. Единственная миграция `0001` пишется здесь; остальным — только через номера диапазонов.
- **Закрывает:** R03-01, R03-04, R18-03, R19-01. Также по матрице: R03-05, R25-02.

## P3A-04b. Доработка контрактного набора порта хранения и транзакций

- **Результат:** контрактный набор `tests/support/sql-port-contract.ts` пригоден для адаптера хоста (P3C-04), а ядро и порт обрабатывают автооткат SQLite без нарушения атомарности (ревью T117: R-1…R-5).
- **Файлы:** `tests/support/sql-port-contract.ts`, `tests/sqlite-port-contract.test.ts`, `tests/support/sqlite-port.ts`, `tests/sqlite-port-guard.test.ts`, `src/core/storage/{unit-of-work.ts,sql-port.ts}` + тесты, `src/core/storage/migrate.test.ts` (владелец P3A-04).
- **Вход:** ADR-0002 §3, §5а; ADR-0004 M-2; ревью T117 (R-1…R-5); `contracts.md` C-STO-1.
- **Выход:** C-STO-1 1.1: класс ошибки `TxAbortedError` (транзакция снята SQLite), код `transaction_aborted` в `UnitOfWork`; контрактный набор без требований, которых нет у хоста.
- **Зависит от:** P3A-04.
- **Проверки (литералы):** (1) **R-1:** случай «`MigrationHost.apply` отвергает оператор из нескольких инструкций» **убран из общего набора** (настоящий хост и фейковый хост SDK принимают его: `database.exec`); он остаётся тестом тестового хоста либо параметром набора «строгий хост»; отказ `multi_statement` — **правило ядра** (`verifyMigrationLock` и `runMigrations` до первого вызова хоста) до вызова хоста; адаптер хоста P3C-04 его не реализует и набор от него этого не требует. (2) **R-2:** обработчик перехватил ошибку, после которой SQLite сам откатил транзакцию (`INSERT OR ROLLBACK`, `RAISE(ROLLBACK)`; на хосте — `SQLITE_FULL`/`IOERR`/`BUSY`), и продолжил писать: порт отказывает в `run/get/all` при `depth > 0 && !db.inTransaction` (`TxAbortedError`); запись **не фиксируется** в autocommit; `uow.run` возвращает `Result` с ошибкой `transaction_aborted`, а **не бросает** сырое `SqliteError`; тест: после перехваченного автоотката и записи в обработчике строк нет, `Result` — ошибка, следующая единица работы пишет. То же требование — в контрактном наборе для P3C-04 и в ADR-0004 M-2 (8). (3) **R-3 (T301, D-01; было `SqlConstraintError` на COMMIT — заменено P3C-04f):** отложенный FK (`PRAGMA foreign_keys=ON`, `DEFERRABLE INITIALLY DEFERRED`) → **`TxAbortedError`** на COMMIT (P3C-04f, T235 Z-01), следующая транзакция работает, строк 0. (4) **R-4:** `CREATE TRIGGER … BEGIN UPDATE a SET x = CASE WHEN 1 THEN 2 END; END` → допустим; `CREATE TRIGGER … BEGIN SELECT 1;` (незакрытое тело) → `multi_statement`. (5) **R-5:** `iterate` в `FORBIDDEN` сканера; сканер охватывает все файлы `tests/support/**`, импортирующие драйвер (или драйвер разрешён только в `sqlite-port.ts`); заголовок `sqlite-port-guard.test.ts` — удерживаются `Database` и `Statement`.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage tests/sqlite-port-contract.test.ts tests/sqlite-port-guard.test.ts`
- **Ворота:** G1.
- **Интеграция:** принять **до P3C-04** (P3C-04 запускает набор на адаптере).
- **Закрывает:** R18-03 (часть), R19-01 (часть).

## P3A-04c. Доработка раннера миграций: пустая база и `meta` без столбца

- **Результат:** закрыты дефекты принятой P3A-04, найденные ревью P3C-04 (T175, S-07); срок — **до первой `breaking`-миграции и до P3D-01**; владелец хранилища.
- **Файлы:** `src/core/storage/{migrate.ts,safe-mode.ts}` + тесты.
- **Вход:** ADR-0002 §3; ревью T175 S-07.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3A-04.
- **Проверки (литералы):** (1) пустая база (без `meta`) и `MIGRATION_DEFS` с `breaking`-миграцией `version=2`: `runMigrations` не бросает `SqliteError: no such table: meta`, копия не требуется (нечего терять), результат — `{status:"ready", schemaVersion:2}`, применены все операторы `0001` и `breaking`-миграции (литералом `число операторов 0001 + 2`; `meta.schema_version` хранит одну строку, версий `[1,2]` не бывает; T192). (2) `meta` существует, но без столбца `value`: результат `schema_unreadable` (безопасный режим с этой причиной), не сырое исключение (`safe-mode.ts`). (3) **перенесено в P3C-04b, проверка (8):** тест `storage-start.test.ts` идёт с пустой базы без обхода (T192).
- **Правило пустой базы (T192, ADR-0002 §3):** база пуста, только если нет `meta` **и** `host.appliedCount() === 0`; нет `meta`, но применённые операторы есть — `schema_unreadable` (безопасный режим) до `host.apply`.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/migrate src/core/storage/safe-mode`
- **Ворота:** G1.
- **Интеграция:** до P3C-04b и до P3D-01.
- **Закрывает:** R19-01 (часть).

## P3A-04d. Раннер миграций: полный сброс не считается пустой базой

- **Результат:** закрыто замечание M-04 ревью P3A-04c (T188): охрана данных не держится на неидемпотентности `0001`; срок — **до первой `breaking`-миграции**; владелец хранилища.
- **Файлы:** `src/core/storage/migrate.ts` + тесты; `src/core/storage/migrations/0001-initial.ts` — только комментарий (операторы и отпечаток `migrations.lock` не меняются; T203, R-03).
- **Вход:** ADR-0002 §3 (T192); ревью T188 M-04.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3A-04c.
- **Проверки (литералы):** (1) `_bb_migrations` и `meta` удалены, пользовательские таблицы есть, в списке `breaking`-миграция → результат `safe_mode / schema_unreadable`, `breaking` не исполнена, строки таблиц целы. (2) Пустая база (нет таблиц, кроме `sqlite_%` и служебной хоста) → `breaking` не требует копии (проверка P3A-04c (1) не ломается). (3) Комментарий у `0001`: без `IF NOT EXISTS` (намеренно).
- **Проверки по ревью (T203, T198 R-01…R-02, QA T197):** (4) **R-01:** в базе только `sqlite_sequence` (таблица с `AUTOINCREMENT`, строка вставлена, таблица удалена) → `{status:"ready", schemaVersion:2}`, хост вызван один раз (мутант «не исключать `sqlite_%`» убит). (5) **ESCAPE:** таблица `sqlitexfoo` (пользовательская) → `schema_unreadable`, а не пустая; таблица `_bb_migrationsx` — данные, не служебная (мутант «без `ESCAPE`» убит). (6) **Фильтр имён:** пользовательские таблицы с именами на `t…` и `sqlite?` считаются данными (мутант «`NOT LIKE 't%'`» убит). (7) **Представления:** база, где есть только представление `v` и нет таблиц, пуста (`ready`); представление вместе с пользовательской таблицей — данные, `schema_unreadable` (мутант «представления — данные» убит). (8) **R-02:** тест «`meta` переименована при применённых операторах → `schema_unreadable`, версия 0» (название по сути), строка `if (r.ok) expect(...schemaVersion).toBe(0)` убрана; мутант `schemaVersion: state.version` признан эквивалентным (без `meta` версия всегда 0).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/migrate`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-04c; до первой `breaking`-миграции.
- **Закрывает:** R19-01 (часть).

## P3A-04e. Правило версии миграции в замке

- **Результат:** порядковая версия миграции (ADR-0002 §3, T257 F-4); срок — **до регистрации первой миграции кроме `0001`** (в том числе `0101`); владелец хранилища.
- **Файлы:** `src/core/storage/migrate.ts` (`verifyMigrationLock`, `schemaVersionStatement`), `migrations.lock` (поле `version=`), `tests/migrations-lock.test.ts` + тесты.
- **Вход:** ADR-0002 §3; README §2.4; ревью T251 F-4.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3A-04d.
- **Проверки (литералы):** (1) замок `0001 version=1`, затем запись `0101 version=3` → `migration_lock_violation` (пропуск); `0101 version=1` → то же (повтор); `0101 version=2` → принят. (2) Оператор записи версии при `schema_version=5` и миграции версии 3 не понижает значение (остаётся `5`). (3) `breaking`-миграция версии 3 при `schema_version=2` без проверенной копии не применяется (`backup_required`, группы 3 и 4 не применены); при `schema_version=5` и известной коду версии 3 — `schema_too_new` до `host.apply` (буквальный сценарий «v3 при 5» недостижим, T271 О-2). Оператор версии — числовое сравнение `CAST` (ADR-0002 §3, О-1); подпричина `version_not_sequential` наряду с `version_decreasing` принята (О-3); тест: `9 → 10` повышает, `10 → 9` не понижает. (4) Существующая запись `0001` получает `version=1`, отпечаток текста не меняется.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/migrate tests/migrations-lock.test.ts`
- **Ворота:** G1.
- **Интеграция:** до регистрации интегратором любой миграции кроме `0001`.
- **Закрывает:** R19-01 (часть).

## P3A-04f. Срок и одноразовость разрешения `breaking` по копии

- **Результат:** раннер проверяет срок и целостность разрешения (ADR-0002 §3, T257 R-04); срок — **до первой `breaking`-миграции**; владелец хранилища.
- **Файлы:** `src/core/storage/migrate.ts` + тесты.
- **Вход:** ADR-0002 §3; ревью T253 R-04.
- **Выход:** C-STO-1: результат `safe_mode/backup_required` несёт `schemaVersion` текущей схемы (форма результата раннера не меняется — поле уже есть); `runMigrations` получает обязательный `now: () => number` (внутренняя зависимость, не контракт C-STO-1; без источника времени группа не применяется, `now` бросил → `migration_failed/runner_exception`, T312 R2-03).
- **Зависит от:** P3A-04e.
- **Проверки (литералы):** (1) `backup_last_verified_at = T`, применение в `T + 86 400 000 мс` → `breaking` применяется; в `T + 86 400 001 мс` → `{ok:true, value:{status:"safe_mode", schemaVersion:<текущая>, reason:"backup_required"}}`, группа не применена. (2) `backup_verified_for_version = 2`, группа версии 3 → не применяется. (3) пустой `backup_last_sha256` или `backup_last_file` → не применяется. (4) после применения группы версии 2 ключ `backup_verified_for_version` отсутствует; повторная группа версии 4 без новой копии → `backup_required`.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/migrate`
- **Ворота:** G1.
- **Интеграция:** после P3A-04e; до первой `breaking`-миграции и до P8-02b.
- **Закрывает:** R19-01 (часть).

## P3A-04g. Тесты миграций не зависят от последней версии

- **Результат:** принятые тесты перестают содержать литералы «последняя версия / число операторов»; следующая миграция их не трогает (T325, п.2).
- **Файлы:** `tests/support/released-migrations.ts` (закреплённый литерал выпущенных миграций: `{file, version, statements, fingerprint}` для `0001`, `0101`, `0010`), `src/adapters/bb/storage-start.test.ts`, `tests/node-keys-migration.test.ts`, `tests/migrations-lock.test.ts`, `tests/composition-storage.test.ts`.
- **Вход:** ADR-0002 §3 (выпущенная миграция неизменна); решение T325.
- **Выход:** без смены контрактов.
- **Зависит от:** P3A-09.
- **Проверки (литералы):** (1) закреплённый список — **литерал**, переписанный вручную (не вычисляется из `MIGRATIONS`); выпущенные записи неизменны. (2) Тест «`MIGRATIONS` начинается с закреплённого списка один в один (префикс), дальше — только новые записи с `version = предыдущая + 1`». (3) Ожидания «версия после применения всех миграций» и «число применённых операторов» выводятся из закреплённого списка **плюс** `MIGRATIONS.slice(pinned.length)` только в проверках монотонности, а не как литерал; мутация «подменить версию последней миграции» краснит (2). (4) Добавление тестовой миграции в `MIGRATIONS` не меняет ни один из четырёх файлов (проверка на фикстуре). (5) Правило для P3A-09: до слияния этой карточки автор новой миграции обновляет литералы по списку файлов в своей карточке.
- **Команда:** `cd plugins/imperium && npx vitest run src/adapters/bb/storage-start tests/node-keys-migration.test.ts tests/migrations-lock.test.ts tests/composition-storage.test.ts`
- **Ворота:** G1.
- **Интеграция:** после P3A-09; до следующей миграции (первой после `0010`).
- **Закрывает:** R19-01 (часть).

## P3A-04h. Одна функция «какая `breaking`-группа заблокирована»

- **Результат:** решение «нужна ли копия» живёт только в раннере; адаптер вызывает ту же функцию (T346, R-02); срок — **до слияния P3C-04e**; владелец хранилища.
- **Файлы:** `src/core/storage/migrate.ts` (`blockedBreakingGroup`), экспорт из `src/core/storage/index.ts` + тесты.
- **Вход:** ADR-0002 §3 («Правило копии живёт только в раннере»); ревью T327 R-01, R-02.
- **Выход:** C-STO-1 без смены формы; функция `blockedBreakingGroup(state, defs, host, meta) → {version}|null` (чистая, без записи).
- **Зависит от:** P3A-04f.
- **Проверки (литералы):** (1) **E1:** база v2, хост применил лишний оператор (`applied > flat.length`), в списке есть `breaking` v3 → `null` (безопасный режим `schema_too_new`), копия не нужна, 0 ключей `backup_*`. (2) `noMeta && applied > 0` → `null` (`schema_unreadable`). (3) **E2:** `backup_verified_for_version=3`, `backup_last_verified_at` свежая, `backup_last_sha256=''` → `{version:3}` (разрешение неполное, копия нужна). (4) Свежая полная четвёрка → `null`. (5) Пустая база → `null`. (6) Раннер и адаптер получают одинаковый результат на всех пяти входах (один код).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/migrate`
- **Ворота:** G1.
- **Интеграция:** до P3C-04e.
- **Закрывает:** R19-01 (часть).

## P3A-05. Журнал событий и дедупликация команд

- **Результат:** append-only журнал `event`, `command_log`, локальная последовательность `origin_seq`, хэш-цепочка.
- **Файлы:** `src/core/storage/{journal.ts,command-log.ts,hash-chain.ts}` + тесты; `tests/sha256-crosscheck.test.ts`; триггеры запрета UPDATE/DELETE **уже в `0001` (P3A-04); P3A-05 их проверяет, `0001` не правит**; ограничения `event` сверх `0001` — запрос архитектору (обязательность `correlation_id` P3A-05 проверяет в коде записи).
- **Вход:** `data-schema.md` §7 (колонки `prev_hash`, `hash` приняты для v1, Q-12 закрыт); ADR-0003 §1.
- **Выход:** C-EVT-1 версия 1 (сигнатуры и причины отказа — `contracts.md`, T141): `appendEvent(tx, event)`, `recordCommand(tx, envelope, outcome)`, `findCommand(reader, commandId)`, `findEventByOrigin(reader, …)`, `verifyChain(reader, originNodeId)`, `verifyJournal(uow)`. **Принятые отклонения:** `Tx` первым параметром (запись разделяет транзакцию с доменной), `reader` у `findCommand`, `origin_seq_out_of_order`.
- **Зависит от:** P3A-04.
- **Проверки:** (1) `UNIQUE(origin_node_id, origin_seq)`: повторная запись пары `(n1, 5)` — **`SELECT` по паре, затем `INSERT` в одной единице работы** — не создаёт строку и возвращает существующий `id`; прямой `INSERT OR IGNORE`/`ON CONFLICT DO NOTHING` дубля пары → `SqlConstraintError: event is append-only` (триггер `event_no_replace`, `data-schema.md` §7); дедупликация входящих (`inbox`) — `ON CONFLICT … DO NOTHING`, `changes = 0` → обработчик не вызывается. (2) `origin_seq` монотонен без пропусков для узла: три события подряд → `1,2,3`; откат транзакции после второго оставляет `1,2` и следующее получает `3`. (3) `findCommand(c1)` после `recordCommand` возвращает сохранённый исход; повторное исполнение той же команды не пишет второго события (A09). (4) `UPDATE event SET reason='x'` и `DELETE FROM event` падают. (5) Хэш-цепочка (C-EVT-1): `hash = SHA-256(canonical({prev_hash, id, origin_node_id, origin_seq, action, entity_refs, payload}))`; цепочка **по источнику** (`origin_node_id`), `prev_hash` = `hash` предыдущей записи этого источника, у первой — фиксированная константа. Подмена `payload_json` события №3 источника `n1` → `verifyChain(n1)` возвращает `{ok:false, firstBadSeq:3}`; нетронутая цепочка → `{ok:true}`; проверка выполняется при старте и по расписанию, расхождение → health `down` для журнала и событие `journal.tamper_suspected`. Защита — от случайной порчи, не от процесса с правами БД (ограничение записано). (6) Запись события содержит `actor`, `action`, `reason`, `correlation_id`, `causation_id`, `entity_refs[{type,id,rev}]` — отсутствие `correlation_id` → ошибка записи. **Негативные:** `confidence` вне `observed|reported|reconciled|inferred|coalesced` отвергается.
- **Решения T141 (ревью T136):** (B-1) отказ записи журнала или команды **прерывает единицу работы** (исключение `InvalidArgument` с `reason`, отображается в `unit-of-work.ts`); тест: `updateByRev` + `appendEvent` без `correlation_id` → после `run` доменная запись не изменена, событий 0, `error.reason = correlation_id_required`, один уровень `Result`; (S-1) SHA-256 в ядре узаконен (ADR-0007 «Последствия»), тест-сверка `tests/sha256-crosscheck.test.ts` с `node:crypto` вне ядра; (S-3) `verifyJournal` не держит пишущую транзакцию: проверка цепочек в `UnitOfWork.read`, **инкрементальная** от последней проверенной точки (`meta`, ключ `journal_verified_seq:<origin_node_id>`), полная реже (период — `long-run-parameters.md`); запись health и события — не здесь, а P3D-07 (M-4, одна логика переходов); (S-4) `canonicalJson` принимает только простые объекты и массивы, `Date`/`Map` → `payload_not_canonical`, литеральный негативный тест; (M-2) проверка `entity_refs` (`entity_refs_invalid`); (M-3) тест A09 через `findCommand`; (M-6) `commandId` через `blank()`; комментарий в `journal.ts` об отсутствии окна гонки SELECT→INSERT (синхронная `run`, одно соединение, `UNIQUE` и `event_no_replace`).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/journal src/core/storage/command-log src/core/storage/hash-chain`
- **Ворота:** G1.
- **Интеграция:** после P3A-04; потребляется P3B-01 и P3D-01.
- **Закрывает:** R17-03, R17-04, R08-05 (дедуп команд), R18-02. Также по матрице: R26-12, R17-10 (часть).

## P3A-05b. Доработка журнала: точки проверки, `undefined`, усечение

- **Результат:** закрыты решения T160 по ревью P3A-05 (T151: Q-1/N-8, Q-2, N-2, N-9, N-10, N-11, N-12); срок — **до P3D-07** (точки) и **до P3B-01** (правило `undefined`).
- **Файлы:** `src/core/storage/{journal.ts,hash-chain.ts}` + тесты (файлы P3A-05).
- **Вход:** `contracts.md` C-EVT-1 (T160); `data-schema.md` §7, §1 (`meta`); ревью T151.
- **Выход:** C-EVT-1 версия 1: `verifyJournal(uow, { full? })` → `{ok, badOrigins, verifiedUpTo, points}` без записи; `saveJournalCheckpoints(tx, points, now)` вызывает P3D-07.
- **Зависит от:** P3A-05.
- **Проверки (литералы):** (1) **Q-1/N-8/N-11:** `verifyJournal` не принимает `now` и не пишет в `meta` (`calls == ["read"]`); вердикт возвращается и в безопасном режиме; `saveJournalCheckpoints` пишет точки только если `point.seq` выросла (N-12: повтор без новых записей не меняет `updated_at`) и **не** в обход `putMeta`. (2) **N-9:** точка без записи `seq` (удалён хвост, P9) или с другим `hash` → `badOrigins` с `firstBadSeq = point.seq`, точка не понижается; (3) **N-10:** запись-точка пересчитывается (подмена `payload_json` записи-точки при нетронутом `hash` → видна, P1). (4) **N-2:** `canonicalJson` пропускает `undefined` у ключа объекта (`{a:undefined,b:1}` → `{"b":1}`), отвергает в массиве и на верхнем уровне (`payload_not_canonical`); тесты `hash-chain.test.ts` приведены к правилу `data-schema.md` §7. (5) **Q-2:** старт использует `full:true` — тест P3D-01 «подмена `hash` строки ниже точки → `down`» (P3); инкрементальная проверка — для планового режима (P3D-07).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/journal src/core/storage/hash-chain tests/sha256-crosscheck.test.ts`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-05; до P3D-07 и P3B-01.
- **Закрывает:** R17-03 (часть), R17-10 (часть).

## P3A-06. Outbox и inbox: репозитории и транзакционная запись намерений

- **Результат:** репозитории `outbox`/`inbox` и правила состояний без вызова внешних систем (диспетчер — P3D-01).
- **Файлы:** `src/core/storage/{outbox.ts,inbox.ts}` + тесты.
- **Вход:** ADR-0003 §1–§3; `data-schema.md` §7.
- **Выход:** C-OUT-1 (часть хранения; сигнатуры по реализации, T192 R-06): `enqueue(tx, intent) → {id, duplicate}` (отказы `dedupe_conflict`, `effect_class_mismatch`), `createOutboxRepository(uow): {claim(now, limit), markDone|markFailed|markUnknown(id, {now, error?, reconciliation?}), recoverOnStart(now)}` (`markUnknown` — только `mutating`), `quarantineOutbox(tx: Tx): void`, `putInbox(tx, {id, source, sourceKey, payload, receivedTs}) → {id, duplicate}`, `markInboxProcessed(tx, id, {now, result})`. Переходов повтора и отмены нет — назначены P3D-01 (T184 R-03).
- **Зависит от:** P3A-04, P3A-05.
- **Проверки:** (1) Два `enqueue` с одним `dedupe_key` дают одну строку. (2) Исключение между записью доменной сущности и `enqueue` откатывает обе записи (после rollback `outbox` пуст) — тест A21 на уровне хранения. (3) `claim` переводит `pending→inflight`, `attempts` растёт 0→1 в той же транзакции; два одновременных `claim` одной строки — выдаёт её только одному. (4) `recoverOnStart()`: `inflight` класса `mutating` → `unknown`; `inflight` класса `read` и `idempotent` → `pending`; 3 строки каждого вида — ожидаемые состояния литералами. (5) `inbox.put('bb','bb:thread.created:thr_1:3',…)` дважды → одна строка, второй вызов возвращает `duplicate=true`. (6) Класс эффекта вне `read|idempotent|mutating` отвергается. **Негативные:** `markDone` для строки в `unknown` без явного результата сверки отклоняется (`reconciliation_required`).
- **Решения T160 (ревью P3A-07 R-01, P3A-04b N-1/N-2, P3A-05 N-3), P3A-06 правит `unit-of-work.ts`:** (1) `quarantineOutbox(tx: Tx): void` вызывается из хука `onQuarantine(reason, tx)` **до включения запрета** (ADR-0002 §5); тест: после карантина строки `mutating` в `unknown`, затем запись отказывает `safe_mode`. (2) **N-1:** `assertNoTransactionControl` снимает ведущие `;` (`/^(?:\s+|;|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/`); литералы `";COMMIT"`, `" ; ROLLBACK"` → `invalid_argument`, строк 0. (3) **N-2:** `tx.get("COMMIT")`, `tx.all("ROLLBACK")` → `invalid_argument`, строк 0 (мутант «без проверки в `get`/`all`» убивается). (4) **«Отравление» единицы (P3A-05 N-3):** после отказа журнала или команды (`InvalidArgument`, брошенный внутри `run`) `tx` помечается отравленной, и `run` откатывает единицу, **даже если обработчик перехватил исключение** или проигнорировал `Result` вложенной `run`; тест: `updateByRev` + перехваченный отказ `appendEvent` → `{ok:false}`, доменной записи и события нет (по образцу `TxAbortedError`); срок — вместе с P3A-06, до потребителей P3B-01.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/outbox src/core/storage/inbox`
- **Ворота:** G1.
- **Интеграция:** после P3A-05.
- **Закрывает:** R18-01, R18-02, R11-13 (часть хранения).

## P3A-06b. Запрет `PRAGMA defer_foreign_keys` в `Tx.run`

- **Результат:** обработчик не может превратить немедленное нарушение внешнего ключа в повторяемый отказ `COMMIT` (T283 S-01); владелец `unit-of-work.ts`.
- **Файлы:** `src/core/storage/unit-of-work.ts` + тесты.
- **Вход:** C-STO-1 (перечень запрещённых операторов); ревью T283 S-01.
- **Выход:** C-STO-1 без смены формы: `PRAGMA defer_foreign_keys`, `PRAGMA foreign_keys` и прочие `PRAGMA` в `Tx.run/get/all` → `invalid_argument` до порта.
- **Зависит от:** P3A-06.
- **Проверки (литералы):** (1) `tx.run("PRAGMA defer_foreign_keys = ON")` → `invalid_argument`, строк 0; (2) `tx.run(" ; pragma foreign_keys=OFF")` → то же; (3) `read` пропускает **только `SELECT`/`WITH`**: `read(PRAGMA table_info(x))` → `invalid_argument` (это не дефект; формулировка карточки «PRAGMA table_info через read допустим» была неверной, T325 п.8); схема читается через `SELECT … FROM pragma_table_info('x')`, и такой запрос допустим.
- **Решение T336 (T324 R-02):** обход через `EXPLAIN PRAGMA …` и `EXPLAIN QUERY PLAN PRAGMA …` закрывается тем же правилом: после `EXPLAIN [QUERY PLAN]` снимаются ведущие пробелы, `;`, комментарии и повторяется проверка на `PRAGMA`; тест-литералы: `tx.run("EXPLAIN PRAGMA defer_foreign_keys = ON")`, `"explain query plan pragma foreign_keys=OFF"` → `invalid_argument`, строк 0.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/unit-of-work`
- **Ворота:** G1.
- **Интеграция:** до подключения слоя приложения к сборке (P3D-01b).
- **Закрывает:** R18-01 (часть).

## P3A-06c. Запрет `ATTACH`/`DETACH`/`VACUUM`/`load_extension` в `Tx` и `read`

- **Результат:** обработчик не может подключить внешний файл и писать в него, снять копию в обход порта копии или загрузить расширение (T323 N-1, T349); владелец `unit-of-work.ts`.
- **Файлы:** `src/core/storage/unit-of-work.ts` + тесты.
- **Вход:** C-STO-1 (группа «внешние файлы и расширения»); ADR-0002 §4.
- **Выход:** C-STO-1 без смены формы: `ATTACH`, `DETACH`, `VACUUM` (с `INTO` и без), `load_extension(` → `invalid_argument` до порта в `Tx.run/get/all` и `read`.
- **Зависит от:** P3A-06b.
- **Проверки (литералы):** (1) `tx.run("ATTACH DATABASE ? AS x", [path])`, `" ; attach database ? as x"`, `"EXPLAIN ATTACH …"`, `"DETACH DATABASE x"`, `"VACUUM INTO ?"`, `"vacuum"` → `invalid_argument`, файл по `path` не создан, `database_list` без `x`. (2) `tx.get("SELECT load_extension('x')")`, `"select LOAD_EXTENSION ( 'x' )"` → `invalid_argument`. (3) Ложных срабатываний нет: строка `'ATTACH'` в литерале, колонки `attach_x`, `vacuum_count`, комментарий `-- ATTACH`, `SELECT 1 AS detach` проходят до порта. (4) Узкий порт копии (P8-02) выполняет `VACUUM INTO ?`, `ATTACH … AS bk`, `DETACH … bk` минуя `Tx` — тест P8-02 остаётся зелёным; произвольный оператор через порт копии → отказ.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/unit-of-work src/core/storage/backup`
- **Ворота:** G1.
- **Интеграция:** после P3A-06b; до подключения слоя приложения (P3D-01b) и до P8-02b.
- **Закрывает:** R18-01 (часть).

## P3A-07. `meta`, идентичность экземпляра, защита от отката базы

- **Результат:** запись `meta` (`instance_uuid`, `cluster_id`, `node_id`, `role`, `persist_gen`, `key_state`, `restored_from`), правила безопасного режима из ADR-0002 §5 и ADR-0003 §3 п.2.
- **Файлы:** `src/core/storage/{meta.ts,instance-identity.ts}` + тесты; `src/core/storage/safe-mode.ts` (**причины и тексты карантина и `SafeModeState`/`createSafeModeState` — единое состояние безопасного режима**, файл P3A-04); порт `KvPort` (мелкие флаги) в `src/core/storage/kv-port.ts`.
- **Вход:** ADR-0002 §5, §8; `data-schema.md` §1 (`meta`); ADR-0004 B8 (kv как зеркало `persist_gen`).
- **Выход:** функции `initIdentity()`, `bumpPersistGen()`, **асинхронная** `checkStartupIdentity(kv, meta): Promise<ok|quarantined(reason)>`, `mirrorPersistGen(kv, meta)`, `runStartupIdentityCheck(...)`; закрытый перечень причин и приоритет — ADR-0002 §5 (T141); состояние безопасного режима — **одно** (`getSafeMode` у `UnitOfWork`), обёртки с собственным состоянием нет (F-01).
- **Зависит от:** P3A-04.
- **Проверки:** (1) `initIdentity()` дважды возвращает один и тот же `instance_uuid`. (2) `kv.persist_gen=7`, `meta.persist_gen=5` → `quarantined(db_rollback_detected)`. (3) Равные значения → `ok`. (4) `key_state='key_missing'` → `quarantined(key_missing)`. (5) В режиме `quarantined` новые мутации запрещены (отказ `safe_mode` с причиной); точка `onQuarantine` вызывается один раз. **Перевод строк в `unknown` — вне P3A-07:** `quarantineOutbox(tx: Tx): void` — P3A-06, подключение при старте — P3D-01 (`load_identity` вызывает `runStartupIdentityCheck`), `remote_dispatch → unknown` — P31-06 (T141, F-04). (6) F-02: `restored_from` обновляется при новом откате после прежнего восстановления, не перезаписывается при повторном старте с теми же kv/meta, отказ записи виден; (7) F-03: два перекрывающихся `mirrorPersistGen` не понижают зеркало; (8) F-05: `meta_unreadable` — отдельная причина (тест); (9) F-07: `putMeta` отвергает `role`/`key_state` вне словаря. **Негативные:** запись `role` вне `controller|participant|standalone` отвергается.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/meta src/core/storage/instance-identity`
- **Ворота:** G1.
- **Интеграция:** после P3A-04; потребляется P31-01, P3D-01, P8-04.
- **Закрывает:** R19-03, R19-08 (часть), R25-02 (часть).

## P3A-07b. Доработка идентичности экземпляра: порядок хука карантина

- **Результат:** закрыты замечания повторного ревью P3A-07 (T149: R-01, R-03, R-04, R-06); срок — **до слияния P3A-06** (R-01 блокирует `quarantineOutbox`).
- **Файлы:** `src/core/storage/{instance-identity.ts,meta.ts}` + тесты (файлы P3A-07).
- **Вход:** ADR-0002 §5 (T160); ревью T149.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3A-07.
- **Решение T177 (T171 N-1):** сигнатура хука `onQuarantine(reason, tx): void`, синхронный; thenable отвергается сразу; повтор в том же процессе и уже включённый режим → `quarantined` без исключения, хук 0 раз (тесты «повтор», «D-02» с `calls===2` в новом процессе).
- **Проверки (литералы):** (1) **R-01:** `onQuarantine(reason, tx)` выполняется ДО `enter` в единице работы с `restored_from`; тест «хук пишет строку → запись видна; после возврата запись запрещена (`safe_mode`)»; «хук бросил → состояние включено»; комментарий `instance-identity.ts:116-117` исправлен. (2) **R-03:** `describesIncident` сравнивает `meta_gen` (тест: тот же `kv_gen`, другой `meta_gen` → значение обновлено); хук, отклонённый асинхронно (`async () => { throw … }`) — состояние включено, ошибка видна. (3) **R-04:** `putMeta` отвергает `persist_gen` вне safe integer (`"99999999999999999999"`). (4) **R-06:** сбой хука не теряет `restoredFromError`. (5) Порядок проверок причин — ADR-0002 §5; комментарий `:99-100` исправлен.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/meta src/core/storage/instance-identity`
- **Ворота:** G1.
- **Интеграция:** сразу после P3A-07; принять до P3A-06.
- **Закрывает:** R19-03 (часть).

## P3A-07c. `putMeta` и ключи `backup_*`

- **Результат:** `putMeta` отвергает ключ `backup_*` вне закрытого перечня и значение не по формату (`invalid_argument`); проверка значения вынесена в экспортируемую функцию `validateBackupMeta` в `meta.ts`, пригодную без `Tx`; **перевод `runBackup` на неё — отдельная карточка P8-02c** (`runBackup` пишет вне `UnitOfWork`, в том числе в безопасном режиме `backup_required`, где `Tx` недоступна; T356); владелец `meta`.
- **Файлы:** `src/core/storage/meta.ts` + тесты.
- **Вход:** ADR-0002 §3 (исключение записи `backup_*`, формат отметки); P8-02.
- **Выход:** C-STO-1 без смены формы.
- **Зависит от:** P3A-07b.
- **Проверки (литералы):** (1) `putMeta(tx, "backup_last_file", …)`, `backup_last_sha256`, `backup_last_verified_at`, `backup_verified_for_version` — допустимы; `putMeta(tx, "backup_other", …)` → `invalid_argument`. (2) `backup_verified_for_version = "2x"` → `invalid_argument` (формат `^\d+$`). (3) `validateBackupMeta` на границах: `now=-1`, `1.5` → отказ; `"9007199254740992"` в `backup_last_verified_at` → отказ (`Number.isSafeInteger`, мутант M4 убит); прямой запись `runBackup` в P3A-07c **не проверяется** (P8-02c).
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/meta`
- **Ворота:** G1.
- **Интеграция:** до P8-02b.
- **Закрывает:** R19-01 (часть).

## P3A-08. Каркас i18n и русские формы

- **Результат:** централизованные строки, проверка полноты, русские формы множественного числа, форматирование даты/числа/часового пояса, вычисление ярлыков статусов.
- **Файлы:** `src/core/i18n/{keys.ts,index.ts,keys/<область>.ts}` (по одному файлу на владельца области), `src/ui/i18n/{ru.ts,ru/<область>.ts,translator.ts (`t`, рендер параметров и форм),plural.ts,format.ts,status-label.ts}` + тесты. `ru.ts`/`keys.ts` — агрегаторы (владелец P3A); файлы областей принадлежат пакетам по README §2.3.
- **Вход:** ADR-0006 §7; `docs/glossary.md` (тексты подписей, принят T040), **`data-schema.md` §0b** (перечни значений, порядок приоритета ярлыка, признаки `review_complete`/`evidence_complete`), §0, §0a; ТЗ R06, R17.
- **Выход:** C-I18-1 версия 1; `t(key, params)`, `plural(n, forms)`, `formatDate(ms, tz)`, `formatNumber(n)`, `statusLabel(task)`.
- **Зависит от:** P3A-01, P3A-02.
- **Проверки (литералы):** (1) Ключ в `src/core/i18n/keys` без записи в `ru` → тест падает с текстом, содержащим имя ключа; одинаковый ключ в двух файлах областей → агрегатор отклоняет дубликат; закрытый список ключей = объединение областей. (2) `plural(n,["задача","задачи","задач"])`: 0→«задач», 1→«задача», 2→«задачи», 4→«задачи», 5→«задач», 11→«задач», 12→«задач», 21→«задача», 22→«задачи», 25→«задач», 101→«задача», 111→«задач», 112→«задач». (3) `formatDate(Date.UTC(2026,11,19,23,30), "Europe/Madrid")` → «20.12.2026, 00:30»; тот же момент с `UTC` → «19.12.2026, 23:30». (4) `formatNumber(n)` — локаль `ru-RU`, разделитель групп U+00A0, десятичная запятая, **не более 3 знаков после запятой** с округлением `Intl` (half-expand), без хвостовых нулей; `-0` и отрицательные, округляемые к нулю, → «0»; **`NaN`, `Infinity`, `-Infinity` → исключение** (не конечное число — ошибка вызова). Литералы: `1234.5`→«1 234,5», `0.1+0.2`→«0,3», `1234567.891`→«1 234 567,891», `-1234.5`→«-1 234,5», `-0`→«0». Иная точность (деньги, проценты) — параметром вместе с первым потребителем, без изменения поведения по умолчанию. (5) Значения `task.block_reason` включают `paused_by_owner` и `paused_unverified` (ярлыки различаются: «Приостановлено владельцем» / «Приостановлено (не подтверждено)»). `statusLabel` — по **порядку приоритета `data-schema.md` §0b.2** (10 пунктов), таблица «вход → ожидаемая подпись» литералами на каждый пункт; обязательные: `availability=unknown`+`running` → «Состояние неизвестно», `execution_state=unknown`+`running` → «Состояние неизвестно», `lost` → «Связь потеряна», `paused`+`running` → подпись паузы (`paused_by_owner` «Приостановлено владельцем», `paused_unverified` «Приостановлено (не подтверждено)»), `blocked`+`running` → «Заблокировано», `review`+`acceptance_pending` → «Проверка не выполнена», `review` при `review_complete=false` или `evidence_complete=false` → «Проверка не выполнена», при обоих `true` → «Готов к приёмке»; признаки не колонки (§0b.3); до P7-05/P7-06 проекция отдаёт `false`; машинное значение `phase` при смене локали не меняется. (6) Подстроки `Guild`/`Гильдия` в `ru/**` — 0. (5а) **Полнота каталога** сверяется с литералами `data-schema.md` §0b.1: 8 `phase`, 6 `availability`, **13 `execution_state` (включая `stopped` и `unknown`)**, 24 причины, 4 уровня и 5 результатов доказательства, 5 `event.confidence`; тексты — `glossary.md` §1–§3 (24 причины, `approval_required` = «Нужно подтверждение владельца»); значение без подписи — ошибка с его именем, `statusLabel` на допустимом значении не бросает исключение. (5б) **Тексты** подписей всех словарей каталога (`status.phase`, `availability`, `execution`, `blockReason`, `evidenceLevel`, `evidenceResult`, `eventConfidence`: 8+6+13+24+4+5+5 = 65) сверяются тестом-таблицей «ключ → литерал» с `docs/glossary.md` §1–§3, включая «Нужно подтверждение владельца», «Исход неизвестен», «Не запускалось»; порча любого текста — падение теста. (7) Параметризованное сообщение: `t("task.moved",{count:3})` содержит форму от `plural`. **Негативные:** неизвестный ключ → исключение в тестовом режиме, а не пустая строка.
- **Литералы ключей `common` и `status` (T075, пробел M5):** в тестах каталога закрепляются **перечни ключей** областей `common` (12) и `status` (74: 8+6+13+24+4+5+5+9) — упорядоченными литералами, переписанными вручную; замена ключа при том же числе (`common.copy` → `common.paste`) краснит тест. Правило для новых областей — README §2.3 и строка «Область i18n» в первой карточке пакета.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/i18n src/ui/i18n`
- **Ворота:** G1.
- **Интеграция:** после P3A-02; файлы областей добавляют пакеты своими задачами, агрегатор не правят.
- **Закрывает:** R06-02, R06-04, R06-05, R06-08, R06-13, R06-14, R01-05 (часть).

## P3A-09. Таблица `adapter_capability` и порт записи

- **Результат:** миграция `0010` и функции записи результата зонда и приёма событий (T221 R-02, R-04); владелец хранилища.
- **Файлы:** `src/core/storage/migrations/0010-adapter-capability.ts`, `src/core/storage/capability.ts`, `src/core/storage/migrations/index.ts`, запись `0010` в `migrations.lock` + тесты. **Литералы «последней версии» (T325, п.2) автор обновляет сам, только в четырёх файлах:** `src/adapters/bb/storage-start.test.ts`, `tests/node-keys-migration.test.ts`, `tests/migrations-lock.test.ts`, `tests/composition-storage.test.ts`; **допустимо менять только** числовые литералы версии схемы (2→3) и числа операторов (общее число `85+3+2`), а также строки замка; ожидания поведения, имена тестов и проверяемые условия не меняются — QA и ревью сверяют `git diff` построчно.
- **Вход:** `data-schema.md` §7 («`adapter_capability`»); ADR-0002 §3 (диапазон `0010–0099`, замок); тип `CapabilityRow`/`CapabilityRowSchema` и `CAPABILITY_DETAIL_CODES` из `src/core/ports` (P3C-05c; ребро `storage → capabilities` не вводится, T325).
- **Выход:** `recordCapability(tx, row)`, `listCapability(reader, nodeId) → CapabilityRow[]`; C-STO-1 без смены формы.
- **Зависит от:** P3A-04, P3A-06, P3C-05c (тип строки в `ports`).
- **Проверки (литералы):** (1) на пустой базе `0010` применяется, `migrations.lock` содержит `0010` с отпечатком, тест замка зелёный; последний оператор — запись версии **`3`** (порядковый номер выпуска: `0001`→1, `0101`→2, `0010`→3; ADR-0002 §3; `0010-adapter-capability.ts` — `version: 3`). (2) `recordCapability({nodeId:"n1", surface:"B5/thread.created", available:1, detail:"host_rejected"})` дважды → одна строка, второе значение перезаписывает. (3) `available: 2` → отказ CHECK, `available: null` допустим. (4) `surface:"X9"` отвергнут схемой `CapabilityRowSchema`. (5) `detail` длиннее 64 символов или не из закрытого перечня → `invalid_argument` (текст хоста не записывается); закрытый перечень — `data-schema.md` §7 (`found`, `found_partial`, `absent`, `accepted`, `host_rejected`, `probe_failed`, `not_probed`, `client_reported`). (6) `surface:"B5/thread.created"` принимается схемой P3C-05c; запись и чтение строки с `NULL` в `available` и `detail`.
- **Команда:** `cd plugins/imperium && npx vitest run src/core/storage/capability src/core/storage/migrate`
- **Ворота:** G1.
- **Интеграция:** до P3C-05b и композиции P3C-06; не позже P3D-01.
- **Закрывает:** R02-03 (часть).

