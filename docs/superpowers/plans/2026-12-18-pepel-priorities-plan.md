# Makosh Pepel: приоритеты и доли — план реализации (срез 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Места под лимитом субтредов делятся между главными тредами по приоритету владельца, а неиспользованная доля временно отдаётся другим.

**Architecture:** Чистые функции долей и расширенное решение о допуске в `src/core`; набор ждущих по событиям очереди BB и хранилище приоритетов — адаптеры в `src/adapters/bb`. Обработчик проверки среза 1 передаёт в решение семьи, ждущих и приоритеты из памяти процесса.

**Tech Stack:** как в срезе 1 (TypeScript, `@get-bb/plugin-sdk` 0.6.132, zod 4, `node --test`).

**Spec:** `2026-12-18-pepel-priorities-design.md` рядом с этим файлом; скопировать оба в `docs/superpowers/specs/` и `docs/superpowers/plans/` рабочего дерева.

## Global Constraints

- Начинать только после того, как срез 1 принят итоговым ревью; ветвиться от его принятого коммита (`git merge-base --is-ancestor <принятый коммит> HEAD`).
- Все ограничения плана среза 1 действуют: `src/core` без импортов хоста; обработчик `message.dispatch` не бросает и не делает ввода-вывода сверх `listRunning`; причина ожидания не длиннее 200 символов; тексты плагина на английском; ожидаемые значения в тестах — литералы из этого плана.
- Веса приоритетов: `high` 2, `normal` 1, `background` 0. `normal` — значение по умолчанию и в хранилище не записывается.
- Приоритет меняется только через RPC приложения. Агентского инструмента и команды CLI для записи нет.
- После каждой задачи `npm run check`; в конце `npm run build` и `node ../../scripts/check-manifests.mjs`.

## Review Focus

1. Свободное место, которое никто не может занять: ждут только субтреды семей выше доли. Каждый из них обязан пройти («одолжено»). Тест в задаче 2.
2. Ждущий набор устарел (строка отменена, тред заархивирован): его семья больше не резервирует место. Тест в задаче 3.
3. Лимит упал ниже числа семей (лимит 2, три семьи): третья получает долю 0, ждёт, пока место нужно семье с долей, и проходит, как только ниже доли никто не ждёт; навсегда она не блокируется. Тесты в задачах 1 и 2.
4. Приоритет задан треду, который с тех пор стал субтредом (сменил родителя): запись не действует, семья определяется по новому корню. Тест в задаче 5.
5. Корень семьи неизвестен справочнику (предок не загружен): семьёй считается самый верхний известный предок, обработчик не бросает. Тест в задаче 1.

---

### Task 1: Доли семей и корень семьи

**Files:**
- Create: `src/core/family-shares.ts`
- Modify: `src/adapters/bb/thread-parents.ts` (добавить `rootOf`)
- Test: `test/family-shares.test.mjs`, `test/thread-parents.test.mjs`

**Interfaces:**
- Produces:

```ts
// src/core/family-shares.ts
export type Priority = "high" | "normal" | "background";
export const PRIORITY_WEIGHT: Record<Priority, number>; // high 2, normal 1, background 0
export function familyShares(
  limit: number,
  families: readonly { root: string; priority: Priority }[],
): Map<string, number>;
// thread-parents.ts
interface ThreadParents {
  /** Самый верхний известный предок; сам тред, если у него нет родителя; undefined, если тред неизвестен. Не глубже 32 шагов. */
  rootOf(threadId: string): string | undefined;
}
```

- [ ] **Step 1: Падающие тесты `familyShares`** (семья записана как `id:приоритет`):

| limit | Семьи | Ожидаемые доли |
| --- | --- | --- |
| 8 | `thr_a:high`, `thr_b:normal`, `thr_c:normal` | a 4, b 2, c 2 |
| 8 | `thr_a:normal`, `thr_b:normal` | a 4, b 4 |
| 7 | `thr_a:normal`, `thr_b:normal` | a 4, b 3 |
| 5 | `thr_a:high`, `thr_b:normal` | a 3, b 2 |
| 2 | `thr_a:normal`, `thr_b:normal`, `thr_c:normal` | a 1, b 1, c 0 |
| 2 | `thr_a:normal`, `thr_b:normal`, `thr_c:high` | c 1, a 1, b 0 |
| 8 | `thr_a:normal`, `thr_g:background` | a 8, g 0 |
| 8 | `thr_g:background` | g 0 |
| 0 | `thr_a:high`, `thr_b:normal` | a 0, b 0 |
| 3 | нет семей | пустая карта |

- [ ] **Step 2: Падающие тесты `rootOf`.** После `seed` с `thr_m→null`, `thr_s→thr_m`, `thr_t→thr_s`: `rootOf("thr_t") === "thr_m"`, `rootOf("thr_m") === "thr_m"`, `rootOf("thr_x") === undefined`; с `thr_q→thr_missing`: `rootOf("thr_q") === "thr_q"`; цикл `thr_a→thr_b`, `thr_b→thr_a`: `rootOf("thr_a")` возвращает строку и не зависает.
- [ ] **Step 3: Запустить, убедиться в падении.**
- [ ] **Step 4: Реализовать** по п. 3 спецификации: весь лимит делится между нефоновыми семьями методом наибольших остатков (при равенстве — приоритет выше, затем id по возрастанию), затем семья с долей 0 забирает одно место у семьи с наибольшей долей, если та больше 1. Добавить к таблице случай: лимит 4, `thr_a:high`, `thr_b:normal` → a 3, b 1; лимит 3, `thr_a:high`, `thr_b:normal`, `thr_c:normal` → a 1, b 1, c 1.
- [ ] **Step 5: `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(pepel): split the subthread limit between main threads by priority`.

### Task 2: Решение о допуске с долями

**Files:**
- Modify: `src/core/admission.ts`
- Test: `test/admission.test.mjs`

**Interfaces:**
- Consumes: `familyShares`, `Priority` (задача 1).
- Produces (расширение среза 1, прежние поля без изменений):

```ts
interface AdmissionInput {
  // …поля среза 1…
  /** Без этого поля решение работает как в срезе 1. */
  families?: {
    rootOf(threadId: string): string | undefined;
    priorityOf(root: string): Priority;
    /** Треды, которых держит Pepel на этом хосте. */
    waiting: readonly string[];
  };
}
type AdmissionPass = /* срез 1 */ | "lent";
type Admission =
  | { action: "proceed"; why: AdmissionPass }
  | { action: "wait"; cause: "limit"; running: number; limit: number }
  | { action: "wait"; cause: "share"; familyRunning: number; share: number };
export function waitReason(wait: Extract<Admission, { action: "wait" }>): string;
```

- [ ] **Step 1: Падающие тесты.** База: `limit:4`, главные `thr_m1`, `thr_m2` (оба `normal`, доли 2 и 2), субтреды `thr_a1…thr_a4→thr_m1`, `thr_b1→thr_m2`, фоновый главный `thr_g` с субтредом `thr_g1`. Спрашивают о треде в первом столбце:

| Тред | Работают | Ждут | Ожидание |
| --- | --- | --- | --- |
| `thr_a3` | `thr_a1`, `thr_a2` | — | `proceed`, `lent` |
| `thr_a3` | `thr_a1`, `thr_a2` | `thr_b1` | `{action:"wait", cause:"share", familyRunning:2, share:2}` |
| `thr_a3` | `thr_a1`, `thr_a2` | `thr_a4` | `proceed`, `lent` (ждёт своя семья) |
| `thr_a3` | `thr_a1`, `thr_a2` | `thr_a3` | `proceed`, `lent` (себя не считать) |
| `thr_b1` | `thr_a1`, `thr_a2`, `thr_a3` | — | `proceed`, `free` |
| `thr_b1` | `thr_a1…thr_a4` | — | `{action:"wait", cause:"limit", running:4, limit:4}` |
| `thr_g1` | `thr_a1` | — | `proceed`, `lent` |
| `thr_g1` | `thr_a1` | `thr_b1` | `wait`, `cause:"share"`, `familyRunning:0`, `share:0` |
| `thr_a2`, `thr_m1:high` | `thr_a1`, `thr_b1` | — | `proceed`, `free` (доля `thr_m1` — 3) |
| `thr_c1→thr_m3`, лимит 2, все семьи обычные | `thr_b1` | — | `proceed`, `free` (активны `thr_m2`, `thr_m3`, доли 1 и 1) |
| `thr_c1→thr_m3`, лимит 2, все семьи обычные | `thr_b1` | `thr_a1` | `wait`, `cause:"share"`, `familyRunning:0`, `share:0` (доли `thr_m1` 1, `thr_m2` 1, `thr_m3` 0; место придержано для `thr_m1`) |
| `thr_a1`, лимит 2, все семьи обычные | `thr_b1` | `thr_a1`, `thr_c1` | `proceed`, `free` |
| `thr_a3`, `rootOf` возвращает `undefined` для всех | `thr_a1`, `thr_a2` | `thr_b1` | не бросает; `proceed` |
| любой случай среза 1 без поля `families` | | | результат прежний, у ожидания `cause:"limit"` |

  Тексты: `waitReason({action:"wait", cause:"limit", running:4, limit:4}) === "4 of 4 subthreads running"`; `waitReason({action:"wait", cause:"share", familyRunning:2, share:2}) === "2 of 2 places of this main thread used; a free place is kept for another"`.

- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать** по п. 2 и 4 спецификации. Активные семьи — корни работающих субтредов хоста, корни ждущих и корень самого треда; тред с неизвестным корнем в доли не входит.
- [ ] **Step 4: Обновить `src/adapters/bb/admission-gate.ts`** под новую сигнатуру `waitReason` (поведение прежнее) и его тесты.
- [ ] **Step 5: `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(pepel): lend unused places, keep a free one for a family under its share`.

### Task 3: Набор ждущих

**Files:**
- Create: `src/adapters/bb/waiting.ts`
- Test: `test/waiting.test.mjs`

**Interfaces:**
- Produces:

```ts
export interface QueuedEntry {
  id: string;
  threadId: string;
  waitingOn: { kind: string; pluginId?: string } | null;
}
export function createWaiting(pluginId: string): {
  queued(entry: QueuedEntry): void;   // учитывает строку, только если её держит этот плагин; иначе снимает её
  gone(entry: QueuedEntry): void;     // dispatched или cancelled
  forget(threadId: string): void;
  threads(): string[];
};
```

- [ ] **Step 1: Сверить имена полей** строки очереди с `ThreadQueuedMessage` в `node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts` (`id`, `threadId`, `waitingOn.kind`, `waitingOn.pluginId`); при расхождении привести `QueuedEntry` к реальным именам и записать это в отчёт задачи.
- [ ] **Step 2: Падающие тесты** (плагин `makosh-pepel`): строка `{id:"q1", threadId:"thr_b1", waitingOn:{kind:"plugin", pluginId:"makosh-pepel"}}` → `threads()` равно `["thr_b1"]`; вторая строка `q2` того же треда, затем `gone(q1)` → по-прежнему `["thr_b1"]`; `gone(q2)` → `[]`; строка с `pluginId:"concurrency-limit"` → `[]`; строка `q1` сначала наша, затем `queued` с `waitingOn:null` → `[]`; `forget("thr_b1")` при двух строках → `[]`; `gone` неизвестной строки не бросает.
- [ ] **Step 3: Запустить, убедиться в падении.**
- [ ] **Step 4: Реализовать** на `Map<threadId, Set<entryId>>`.
- [ ] **Step 5: `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(pepel): track which subthreads the plugin is holding`.

### Task 4: Хранилище приоритетов

**Files:**
- Create: `src/adapters/bb/priority-store.ts`
- Test: `test/priority-store.test.mjs`

**Interfaces:**
- Produces:

```ts
export function createPriorityStore(db: Database.Database): {
  get(root: string): Priority;                 // "normal", если записи нет
  set(root: string, priority: Priority): void; // "normal" удаляет запись
  forget(root: string): void;
  all(): Record<string, "high" | "background">;
};
```

  Хранение: существующая таблица `state`, ключ `priorities`, JSON-объект; чтение — из копии в памяти, загруженной при создании. Запись, которая не разбирается схемой, читается как пустая.

- [ ] **Step 1: Падающие тесты:** новое хранилище → `get("thr_m1") === "normal"`, `all()` равно `{}`; `set("thr_m1","high")` → `get` равно `"high"`, новое хранилище на той же базе тоже отдаёт `"high"`; `set("thr_m1","normal")` → `all()` равно `{}`; `forget` неизвестного не бросает; в `state` лежит мусор `"{oops"` → `all()` равно `{}`.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать.**
- [ ] **Step 4: `npm run check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): store the priority the user gives a main thread`.

### Task 5: Подключение в сервере

**Files:**
- Modify: `server.ts`, `lib/contract.ts`, `src/adapters/bb/admission-gate.ts`, `src/core/limit-text.ts`, `src/core/agent-instructions.ts`
- Test: `test/limit-plugin.test.mjs`, `test/limit-text.test.mjs`, тест правил для тредов

**Interfaces:**
- Consumes: всё из задач 1–4.
- Produces: RPC `prioritySet: { input: { threadId: string; priority: Priority }, output: limitStatusSchema }`; в `limitStatusSchema` поле `families: { threadId, title, priority, running, share, waiting }[] | null` (заменяет `mains` среза 1; главный тред без субтредов входит с нулями).

- [ ] **Step 1: Падающие тесты:** (а) при двух обычных семьях, лимите 4, двух работающих субтредах первой и ждущем субтреде второй обработчик для третьего субтреда первой возвращает `{action:"wait", reason:"2 of 2 places of this main thread used; a free place is kept for another"}`; (б) события `message.dispatched` и `message.cancelled` вызывают `recheck("message.dispatch")`; (в) `prioritySet` для треда с родителем отклоняется с кодом `not_a_main_thread`, для неизвестного — `unknown_thread`; (г) `prioritySet({threadId:"thr_m1", priority:"high"})` вызывает `recheck` и меняет `families` в ответе: `thr_m1` — `share:3` при лимите 4 и второй обычной семье; (д) `thread.archived` главного треда удаляет его приоритет; (е) тред с приоритетом `high` получил родителя (`experimental_thread.parentChanged`) → его субтреды считаются в семье нового корня; (ж) `describeLimit` печатает строку `  high        2 of 3  Title (thr_m1), 1 waiting`; (з) текст правил содержит `shared between main threads by the priority the user set` и не длиннее 1100 символов.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать подключение.** `createWaiting(bb.pluginId)` на `message.queued` / `message.dispatched` / `message.cancelled`, `forget` на архивацию и удаление; `createPriorityStore(db)`; обработчик передаёт `families` в `decideAdmission`; логика остаётся в модулях, не в `server.ts`.
- [ ] **Step 4: `npm run check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): share the limit between main threads by priority`.

### Task 6: Интерфейс

**Files:**
- Modify: компоненты блока главных тредов из среза 1 (`components/limit-row.tsx`, `components/limit-hero.tsx`), при необходимости новый `components/priority-switch.tsx`
- Test: `test/footer.test.mjs` или тест представления блока

- [ ] **Step 1: Падающий тест представления:** семья `{priority:"high", running:2, share:3, waiting:1}` даёт подпись `2 of 3 · 1 waiting`; `{priority:"background", running:1, share:0, waiting:0}` — `1 on spare places`; `{priority:"normal", running:0, share:2, waiting:0}` — `0 of 2`.
- [ ] **Step 2: Реализовать.** У строки главного треда переключатель High / Normal / Background (три сегмента, доступен с клавиатуры, текущий отмечен `aria-pressed`), подпись из шага 1; смена вызывает `prioritySet` и показывает ответ; ошибка RPC — строкой под переключателем, прежнее значение возвращается.
- [ ] **Step 3: Проверить в браузере** на стенде при ширинах 1440, 1024 и телефонной: одна семья, три семьи с разными приоритетами, фоновая семья, длинный заголовок треда, ошибка сохранения. Снимки в `$BB_THREAD_STORAGE`.
- [ ] **Step 4: `npm run check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): set a main thread's priority from the popover`.

### Task 7: Документы и версия

- [ ] **Step 1:** Навык, `PLUGIN_OVERVIEW.md`, `README.md`, описание `pepel_limit_status`: семьи, приоритеты и веса, одалживание, причина ожидания при свободных местах, кто меняет приоритет. `package.json` → `0.3.0`.
- [ ] **Step 2:** `npm run check && npm run build && node ../../scripts/check-manifests.mjs` — все с кодом 0.
- [ ] **Step 3: Commit** `docs(pepel): describe priorities and shares; 0.3.0`.

### Task 8: Проверка на живом BB (после согласия владельца на публикацию)

- [ ] **Step 1:** Явное «да» владельца на merge, push и `bb plugin update makosh-pepel`.
- [ ] **Step 2:** Сценарий: удержать лимит 2; два главных треда; первый запускает три субтреда — работают два, третий ждёт с причиной `2 of 2 subthreads running`; второй главный запускает субтред — тот встаёт в очередь; когда место освобождается, его получает субтред второго главного, а не третий субтред первого. Поставить первому `High`, проверить доли в `bb makosh-pepel limit`. Вернуть лимит и приоритеты.
- [ ] **Step 3:** `bb plugin logs makosh-pepel` за время сценария без предупреждений обработчика.
