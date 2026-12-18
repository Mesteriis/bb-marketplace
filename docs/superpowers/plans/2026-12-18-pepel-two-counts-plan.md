# Makosh Pepel: два счёта — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Лимит Pepel сдерживает только субтреды; главный тред и родитель, которому отвечает ребёнок, начинают ход без очереди.

**Architecture:** Pepel сам отвечает на проверку BB `message.dispatch` и считает работающие треды с родителем против лимита, который хранит в своём состоянии. Встроенный лимит хоста переводится в `auto` и остаётся общим потолком. Решение — чистая функция в `src/core`; справочник родителей, обработчик и хранение — адаптеры в `src/adapters/bb`.

**Tech Stack:** TypeScript, `@get-bb/plugin-sdk` 0.6.132, zod 4, better-sqlite3 (через существующий `lib/store.ts`), React (унаследованные компоненты), тесты `node --test` в `test/*.test.mjs`.

**Spec:** `2026-12-18-pepel-two-counts-design.md` рядом с этим файлом. При старте работы оба файла копируются в рабочее дерево: `docs/superpowers/specs/` и `docs/superpowers/plans/`.

## Global Constraints

- Все пути ниже — от `plugins/pepel` в рабочем дереве, созданном от `origin/main` (в локальном `main` каталога нет).
- `src/core/**` не импортирует `@get-bb/*`, `node:*` и адаптеры; `test/architecture.test.mjs` не ослаблять.
- Обработчик `message.dispatch` никогда не бросает исключение и не запускает дочерних процессов; при любом сбое отвечает `{ action: "proceed" }`.
- Причина ожидания — не длиннее 200 символов: `` `${limit} of ${limit} subthreads running` ``.
- Шипнутые записи миграций в `lib/store.ts` и `LIMIT_MIGRATIONS` не править; новых таблиц не нужно.
- Тексты интерфейса и документации плагина — на английском, как сейчас.
- После каждой задачи: `npm run check`. Перед завершением: `npm run build` и `node ../../scripts/check-manifests.mjs`.
- Коммиты в стиле репозитория: `feat(pepel): …`, `fix(pepel): …`. Push и `bb plugin update makosh-pepel` — только после явного согласия владельца.
- Ожидаемые значения в тестах — литералы из этого плана, не вычисленные тем же кодом.

## Review Focus

1. Обработчик получил тред, которого нет в справочнике родителей (BB перезапущен, тред создан секунду назад): у самого треда родитель берётся из контекста проверки, а неизвестный работающий тред считается субтредом. Тест в задаче 1.
2. `threads.listRunning()` бросил исключение или вернул не массив: ход пропускается, в журнале одна строка предупреждения. Тест в задаче 3.
3. Тред ждёт своей очереди и сам уже числится работающим (повторная попытка после `starting`): себя не считать, иначе лимит 1 никогда не пропустит единственный субтред. Тест в задаче 1.
4. Переезд не смог перевести встроенный лимит в `auto` (`bb` недоступен): лимит субтредов уже сохранён и действует, перевод повторяется на следующем замере, запись в журнал одна. Тест в задаче 4.
5. Родитель сменился или тред заархивирован, пока он числится ребёнком: пропуск «ответ ребёнка» перестаёт действовать сразу после события. Тест в задаче 2.

---

### Task 1: Решение о допуске (чистое ядро)

**Files:**
- Create: `src/core/admission.ts`
- Test: `test/admission.test.mjs`

**Interfaces:**
- Produces:

```ts
export interface AdmissionInput {
  attempt: "start-turn" | "join-turn";
  thread: { id: string; status: string; parentThreadId: string | null };
  /** Хост, на котором пойдёт ход; null, если BB его не назвал. */
  hostId: string | null;
  /** Хост, который ограничивает Pepel; null, пока он неизвестен. */
  limitHostId: string | null;
  limit: number | null;
  senderThreadId: string | "mixed" | null;
  initiator: "user" | "agent" | "system" | "mixed";
  running: readonly { id: string; hostId: string | null }[];
  /** undefined: тред справочнику неизвестен. */
  parentOf(threadId: string): string | null | undefined;
  hasChildren(threadId: string): boolean;
}
export type AdmissionPass = "joining" | "no-limit" | "main" | "other-host" | "child-reply" | "child-notice" | "free";
export type Admission =
  | { action: "proceed"; why: AdmissionPass }
  | { action: "wait"; running: number; limit: number };
export function decideAdmission(input: AdmissionInput): Admission;
/** `3 of 3 subthreads running` */
export function waitReason(limit: number): string;
```

- [ ] **Step 1: Написать падающие тесты** в `test/admission.test.mjs`. База для каждого случая: `thread {id:"thr_s", status:"idle", parentThreadId:"thr_m"}`, `hostId:"host_a"`, `limitHostId:"host_a"`, `limit:2`, `senderThreadId:null`, `initiator:"agent"`, справочник `thr_s→thr_m, thr_a→thr_m, thr_b→thr_m, thr_m→null`. Случаи и ожидания:

| Изменение базы | Ожидание |
| --- | --- |
| `attempt:"join-turn"`, работают `thr_a`, `thr_b` | `{action:"proceed", why:"joining"}` |
| `thread.status:"active"` (и отдельно `"starting"`), работают `thr_a`, `thr_b` | `proceed`, `joining` |
| `limit:null` | `proceed`, `no-limit` |
| `thread.parentThreadId:null`, работают `thr_a`, `thr_b` | `proceed`, `main` |
| `hostId:"host_b"` (и отдельно `null`), работают `thr_a`, `thr_b` | `proceed`, `other-host` |
| цель `thr_m2` с родителем `thr_root`, `senderThreadId:"thr_x"`, `thr_x→thr_m2`, работают два субтреда | `proceed`, `child-reply` |
| то же, но `thr_x→thr_other` | `{action:"wait", running:2, limit:2}` |
| `senderThreadId:"mixed"`, работают `thr_a`, `thr_b` | `wait`, `running:2` |
| `initiator:"system"`, у цели есть дети, работают два субтреда | `proceed`, `child-notice` |
| `initiator:"system"`, детей нет, работают два субтреда | `wait` |
| работает только `thr_a` | `proceed`, `free` |
| работают `thr_a` и главный `thr_m` | `proceed`, `free` (главный не считается) |
| работают `thr_a` и неизвестный `thr_u` | `wait`, `running:2` (неизвестный — субтред) |
| работают `thr_a` и `thr_b` на `host_b` | `proceed`, `free` (чужой хост не считается) |
| `limit:1`, работает только сам `thr_s` | `proceed`, `free` (себя не считать) |
| `limit:0`, никто не работает | `{action:"wait", running:0, limit:0}` |

  И `waitReason(3) === "3 of 3 subthreads running"`.

- [ ] **Step 2: Запустить, убедиться в падении.** Run: `node --experimental-strip-types --no-warnings --import ./test/loader.mjs --test test/admission.test.mjs`. Expected: FAIL, модуль `src/core/admission` не найден.
- [ ] **Step 3: Реализовать `decideAdmission` и `waitReason`** в `src/core/admission.ts`. Порядок проверок — ровно как в разделе «Как работает», п. 2 спецификации; родитель самого треда берётся из `input.thread.parentThreadId`, а не из справочника.
- [ ] **Step 4: Запустить тесты.** Expected: PASS, все случаи таблицы и `waitReason`.
- [ ] **Step 5: Commit** `feat(pepel): decide admission for main threads and subthreads`.

### Task 2: Справочник родителей

**Files:**
- Create: `src/adapters/bb/thread-parents.ts`
- Test: `test/thread-parents.test.mjs`

**Interfaces:**
- Produces:

```ts
export interface ParentRecord { id: string; parentThreadId: string | null }
export interface ThreadParents {
  /** Заполняет справочник списком тредов; при ошибке списка оставляет прежние записи. Никогда не бросает. */
  seed(): Promise<void>;
  note(thread: ParentRecord): void;
  forget(threadId: string): void;
  parentOf(threadId: string): string | null | undefined;
  hasChildren(threadId: string): boolean;
}
export function createThreadParents(deps: {
  list(): Promise<ParentRecord[]>;
  warn(message: string): void;
}): ThreadParents;
```

- [ ] **Step 1: Падающие тесты.** (а) после `seed()` со списком `[{id:"thr_m",parentThreadId:null},{id:"thr_s",parentThreadId:"thr_m"}]`: `parentOf("thr_m") === null`, `parentOf("thr_s") === "thr_m"`, `parentOf("thr_x") === undefined`, `hasChildren("thr_m") === true`, `hasChildren("thr_s") === false`; (б) `note({id:"thr_s",parentThreadId:"thr_n"})` → `hasChildren("thr_m") === false`, `hasChildren("thr_n") === true`; (в) `forget("thr_s")` → `parentOf("thr_s") === undefined`, `hasChildren("thr_n") === false`; (г) `list` бросает → `seed()` не бросает, `warn` вызван один раз, ранее записанный `thr_s` остался.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать** на `Map<string, string | null>`; `hasChildren` — проход по значениям (тредов сотни, индекс не нужен).
- [ ] **Step 4: Запустить тесты.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): keep each thread's parent in memory`.

### Task 3: Обработчик проверки

**Files:**
- Create: `src/adapters/bb/admission-gate.ts`
- Test: `test/admission-gate.test.mjs`

**Interfaces:**
- Consumes: `decideAdmission`, `waitReason` (задача 1); `ThreadParents` (задача 2).
- Produces:

```ts
export interface GateContext {
  attempt: "start-turn" | "join-turn";
  thread: { id: string; status: string; parentThreadId: string | null };
  host: { id: string } | null;
  senderThreadId: string | "mixed" | null;
  initiator: "user" | "agent" | "system" | "mixed";
}
export type GateDecision = { action: "proceed" } | { action: "wait"; reason: string };
export function createAdmissionGate(deps: {
  parents: ThreadParents;
  /** Лимит субтредов и его хост из памяти; без ввода-вывода. */
  limit(): { limit: number | null; hostId: string | null };
  listRunning(): Promise<{ id: string; hostId: string | null }[]>;
  warn(message: string): void;
}): { decide(context: GateContext): Promise<GateDecision> };
```

- [ ] **Step 1: Падающие тесты.** (а) субтред при занятом лимите 2 → `{action:"wait", reason:"2 of 2 subthreads running"}`; (б) главный при том же → `{action:"proceed"}`; (в) `listRunning` бросает → `{action:"proceed"}` и один вызов `warn`; (г) `limit()` бросает → `{action:"proceed"}` и один вызов `warn`; (д) после `decide` для треда `{id:"thr_new", parentThreadId:"thr_m"}` справочник отвечает `parentOf("thr_new") === "thr_m"` (обработчик записывает тред из контекста); (е) для главного треда `listRunning` не вызывается вовсе (счётчик вызовов 0).
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать `createAdmissionGate`.** Весь `decide` в одном `try`; `parents.note(context.thread)` до решения; `listRunning` запрашивается только когда без него не обойтись (после проверок, не требующих счёта).
- [ ] **Step 4: Запустить тесты.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): answer BB's dispatch check without ever failing it`.

### Task 4: Лимит хранится в Pepel; переезд

**Files:**
- Modify: `src/adapters/bb/limit-cli.ts` (добавить `setAuto`)
- Modify: `src/adapters/bb/limit-store.ts` (состояние и источник `migrate`)
- Modify: `src/adapters/bb/limiter.ts`
- Modify: `src/core/limit-text.ts` (источник `migrate`, слова «subthread limit», потолок)
- Test: `test/limit-cli.test.mjs`, `test/limiter.test.mjs`, `test/limit-text.test.mjs`, `test/store.test.mjs` (если там проверяется состояние лимитера)

**Interfaces:**
- Produces:

```ts
// limit-cli.ts
interface LimitCli {
  read(): Promise<HostLimit | null>;
  set(hostId: string, limit: number): Promise<boolean>;      // остаётся, лимитером больше не вызывается
  /** `bb concurrency-limit host <id> auto --json`; false при отказе. */
  setAuto(hostId: string): Promise<boolean>;
}
// limit-store.ts: LIMIT_SOURCES = ["rule", "hold", "manual", "migrate"]
// limiterStateSchema: вместо lastSeen —
//   limit: z.number().int().nonnegative().nullable().default(null)   // лимит субтредов
//   hostId: z.string().nullable().default(null)                       // хост, к которому он относится
//   ceilingReleased: z.boolean().default(false)                       // встроенный лимит уже переведён в auto
// поле lastSeen в старом сохранённом состоянии читается и отбрасывается (схема не strict).
// limiter.ts
interface LimitStatus {
  available: boolean;          // лимит субтредов известен
  hostId: string | null;
  limit: number | null;        // лимит субтредов
  ceiling: number | null;      // что сейчас применяет встроенный лимит хоста (effective)
  automatic: number | null;
  auto: boolean;
  hold: { limit: number; until: number } | null;
  min: number;
  max: number;
  last: LimitChange | null;
}
// createLimiter(...) дополнительно возвращает:
//   current(): { limit: number | null; hostId: string | null }   // синхронно, из памяти
// LimiterDeps дополнительно: onRaised(): void   // лимит вырос или удержание снято
```

- [ ] **Step 1: Падающие тесты `limit-cli`.** `setAuto("host_abcd1234")` запускает `bb` с аргументами `["concurrency-limit","host","host_abcd1234","auto","--json"]` и возвращает `true` при коде 0, `false` при коде 1; `setAuto("bad id")` возвращает `false` без запуска.
- [ ] **Step 2: Падающие тесты `limiter`** (существующие случаи правила переводятся на новый источник лимита; добавить):
  - Переезд с override: хост `{override:11, effective:11, automatic:18}`, состояние пустое → после `onSample` `status().limit === 11`, `status().ceiling` читается заново из хоста, `cli.setAuto` вызван 1 раз с этим хостом, `cli.set` не вызван, в журнале одна запись `{from:11, to:11, source:"migrate"}`.
  - Переезд без override: хост `{override:null, effective:18, automatic:18}`, `limitMax:12` → `limit === 12`, `setAuto` не вызван, запись `{from:18, to:12, source:"migrate"}`.
  - `setAuto` вернул `false`: `limit === 11` сохранён; на следующем `onSample` `setAuto` вызван снова; записей `migrate` в журнале по-прежнему одна.
  - Правило снижает: лимит 6, замер с нагрузкой 2.5× → `limit === 4`, `cli.set` не вызван, запись `{from:6, to:4, source:"rule", cause:"load"}`.
  - Правило не поднимает выше потолка: лимит 8, хост `effective:8`, пять спокойных замеров → `limit === 8`.
  - `hold(9, 2)` при лимите 6: `limit === 9`, `cli.set` не вызван, `onRaised` вызван 1 раз; `hold(3, 2)` при лимите 6: `onRaised` не вызван.
  - `hold(19, 2)` при `automatic:18` → `LimitRefused`.
  - `release()` → `onRaised` вызван 1 раз.
  - Хост не читается (`cli.read()` → `null`) после переезда: `status().available === true`, `status().limit === 6`, `status().ceiling === null`, шаг правила пропущен.
  - `current()` после переезда возвращает `{limit:11, hostId:"host_abcd1234"}` без обращения к `cli`.
  - Чужое число во встроенном лимите после переезда (хост `{override:7, effective:7}`): Pepel не вызывает `setAuto` и `set`, `status().ceiling === 7`.
- [ ] **Step 3: Падающие тесты `limit-text`.** `limitLabel({available:true, limit:6, auto:true, hold:null, …}) === "Subthread limit 6 · auto"`; недоступный → `"Subthread limit unavailable"`; `changeLine` для `{from:11,to:11,source:"migrate",at}` → `"+0 at 18:40: taken over from the host limit"`; `describeLimit` содержит строку `"Main threads are not counted; host host_abcd1234 allows 18 threads in all."` и строку `"The rule keeps the subthread limit within 2–12."`.
- [ ] **Step 4: Запустить, убедиться в падении.** Run: `npm test`. Expected: падают новые случаи.
- [ ] **Step 5: Реализовать.** Лимитер держит копию `{limit, hostId}` в памяти, обновляет её вместе с `store.saveState`; обнаружение «изменено снаружи» по `lastSeen` удаляется; `hostMax` для правила — `host.effective`.
- [ ] **Step 6: Запустить `npm run check`.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(pepel): keep the subthread limit in the plugin and release the host limit`.

### Task 5: Подключение в сервере и два счёта в ответах

**Files:**
- Modify: `server.ts` (около строк 400–415, 492–545, 784–825, 1006–1019, 1122–1128 в `origin/main`)
- Modify: `lib/contract.ts:67-80` (`limitStatusSchema`)
- Test: `test/limit-plugin.test.mjs`

**Interfaces:**
- Consumes: `createAdmissionGate` (задача 3), `createThreadParents` (задача 2), `limiter.current()`, `onRaised` (задача 4).
- Produces: в `limitStatusSchema` — `ceiling: z.number().nullable()`, `running` теперь только субтреды, новое поле `mains: z.array(z.object({ threadId: z.string(), title: z.string().nullable() })).nullable()`.

- [ ] **Step 1: Падающие тесты в `test/limit-plugin.test.mjs`** (через существующий фальшивый SDK): (а) плагин регистрирует ровно один обработчик `message.dispatch`; (б) обработчик для треда без родителя при лимите 1 и одном работающем субтреде возвращает `{action:"proceed"}`; (в) для субтреда — `{action:"wait", reason:"1 of 1 subthreads running"}`; (г) RPC `limitStatus` при работающих `thr_m` (главный) и `thr_s` (субтред) отдаёт `running` длиной 1 с `thr_s` и `mains` длиной 1 с `thr_m`; (д) событие `thread.idle` вызывает `experimental_hooks.recheck("message.dispatch")`; (е) RPC `limitHold` с числом выше текущего вызывает `recheck`; (ж) событие `experimental_thread.parentChanged` с новым родителем меняет ответ `limitStatus` для этого треда.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать подключение в `server.ts`.** `createThreadParents` с `list` на `bb.sdk.threads.list({ archived: false, limit: 200 })`, `seed()` при старте без ожидания; `note` на `thread.active`, `thread.idle`, `thread.failed`, `experimental_thread.parentChanged`; `forget` на `thread.archived`, `thread.deleted`; `recheck` на `thread.idle`, `thread.failed`, `thread.archived`, `thread.deleted` и из `onRaised`; `runningThreads()` делит список на `running` и `mains` по `parentThreadId`. Новый код — вызовы уже готовых модулей, не логика в `server.ts`.
- [ ] **Step 4: Запустить `npm run check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): hold only subthreads at the limit`.

### Task 5a: Правила для тредов

Добавлено владельцем 2026-12-18 через тред планирования (thr_yv4hwjx7ui), после утверждения плана.

**Files:**
- Create: `src/core/agent-instructions.ts`
- Create: `src/adapters/bb/agent-instructions.ts` (регистрация провайдера правил)
- Modify: `server.ts` (только вызов регистрации), описание настроек плагина (новая настройка `agentInstructions`)
- Test: `test/agent-instructions.test.mjs`, `test/limit-plugin.test.mjs` (или отдельный файл рядом, через тот же фальшивый SDK)

**Interfaces:**
- Consumes: `ThreadParents` (задача 2), подключённый в `server.ts` (задача 5).
- Produces:

```ts
// src/core/agent-instructions.ts — чистая функция, без импортов хоста
export function agentInstructions(input: { subthread: boolean }): string;
```

- Механизм: `contributeInstructions((ctx: { threadId; projectId }) => string | null)` из SDK 0.6.132 (в объявлениях SDK он лежит в `bb.agents`; сверить по `node_modules/@get-bb/plugin-sdk/bundled-types/`). Провайдер синхронный и стоит на пути старта треда: никакого ввода-вывода, только память процесса. Сессия держит текст, с которым создана, поэтому текущих чисел (лимит, занято) в текст не вставлять — отсылать к `pepel_limit_status`.
- Признак субтреда — из справочника родителей: `parentOf(threadId)` вернул строку → субтред; `null` или `undefined` (тред неизвестен) → текст для главного.
- Новая настройка `agentInstructions` (boolean, по умолчанию `true`, подпись `Tell agents about the subthread limit and Makosh Pepel's tools`); при `false` провайдер возвращает `null`. Значение настройки провайдер читает из памяти процесса.
- Провайдер никогда не бросает.
- Текст — английский, не длиннее 900 символов. Для главного треда он обязан сказать:
  1. Makosh Pepel limits how many subthreads (threads with a parent) run a turn at once on this Mac and moves that limit with the load; a thread without a parent is never held.
  2. A subthread you spawn or message may wait in the queue with the reason `N of N subthreads running`. That is normal, not a failure: do not respawn it, resend the message or kill anything; it starts when a place frees.
  3. A reply from your own subthread reaches you without waiting.
  4. Before fanning out several subthreads, call `pepel_limit_status` and size the batch to the free places.
  5. Only the user changes the limit, in the Makosh Pepel popover; agents have no tool for it.
  6. For what loads the machine: `hotspot_history`, `pepel_usage`, `bb makosh-pepel status`.
- Для субтреда пункты 1–3 короче: «you are a subthread; your turn may have waited in the queue; your reply to the parent is not held»; пункт 4 остаётся.

- [ ] **Step 1: Падающие тесты** (ожидания — литералы): текст для главного содержит `pepel_limit_status`, `N of N subthreads running`, `hotspot_history`, `pepel_usage` и не длиннее 900 символов; текст для субтреда содержит `you are a subthread`, содержит `pepel_limit_status` и не длиннее 900 символов; плагин регистрирует ровно один провайдер правил; при настройке `false` он возвращает `null`; провайдер не бросает, если справочник родителей пуст (возвращает текст для главного); для треда с родителем в справочнике возвращает текст субтреда.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать.** Текст — в `src/core/agent-instructions.ts`; регистрация — в адаптере; `server.ts` только вызывает.
- [ ] **Step 4: Запустить `npm run check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(pepel): tell each thread about the subthread limit and the plugin's tools`.

### Task 5b: Пункт об архивации субтредов в правилах для тредов

Добавлено 2026-12-18 через тред планирования (thr_yv4hwjx7ui) от имени владельца, после принятия задач 5a и 7.

**Files:**
- Modify: `src/core/agent-instructions.ts`
- Modify: `skills/makosh-pepel/SKILL.md`, `PLUGIN_OVERVIEW.md`, `README.md` (упомянуть пункт)
- Test: `test/agent-instructions.test.mjs`

- В оба варианта текста (главный тред и субтред — субтред тоже может раздавать работу) добавить пункт: «When you no longer need a subthread — its work is accepted and its result is taken — archive it with `bb thread archive <id>`; do not leave finished subthreads open.»
- Предел длины текста — 1100 символов вместо 900 (оба варианта).

- [ ] **Step 1: Падающие тесты** (литералы): текст для главного содержит `bb thread archive` и не длиннее 1100 символов; текст для субтреда содержит `bb thread archive` и не длиннее 1100 символов. Прежние проверки длины «не длиннее 900» заменить на 1100.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать** и дописать упоминание пункта в навык, обзор и README.
- [ ] **Step 4: Запустить `npm run check`, `npm run build`, `node ../../scripts/check-manifests.mjs`.** Expected: все три с кодом 0.
- [ ] **Step 5: Commit** `feat(pepel): tell threads to archive finished subthreads`.

### Task 6: Интерфейс

**Files:**
- Modify: `src/core/slots.ts` (места — субтреды; отметка потолка на шкале)
- Modify: `components/limit-hero.tsx`, `components/limit-row.tsx`, `components/footer-pill.tsx`, `components/footer-indicator.tsx` (только строки с лимитом и списком мест)
- Test: `test/slots.test.mjs`, `test/footer.test.mjs`

**Interfaces:**
- Consumes: `LimitStatusView` с `ceiling` и `mains` (задача 5).
- Produces: `scaleMarks({ limit, min, max, automatic, ceiling })` — добавляет отметку `ceiling`, когда она меньше `automatic`; `buildSlots` без изменения сигнатуры, получает только субтреды.

- [ ] **Step 1: Падающие тесты.** `scaleMarks({limit:6, min:2, max:12, automatic:18, ceiling:18})` → `{fill:33.3, marks:[{value:2,at:11.1},{value:12,at:66.7},{value:18,at:100}]}`; с `ceiling:9` в `marks` есть `{value:9, at:50}`; подсказка футера для 3 работающих субтредов, лимита 8 и 2 главных — `"3 of 8 subthreads running · 2 main threads outside the limit"`.
- [ ] **Step 2: Запустить, убедиться в падении.**
- [ ] **Step 3: Реализовать.** Заголовок поповера: `3 of 8 subthreads running`. Под списком мест — блок `Main threads · outside the limit` со строками главных тредов (заголовок открывает тред, как у остальных строк). Кнопки − и + и переключатель Auto работают как раньше.
- [ ] **Step 4: Проверить в браузере** через предпросмотр плагина на стенде: поповер и футер при ширинах 1440, 1024 и телефонной; состояния «нет субтредов», «лимит занят», «лимит ниже занятого места», «нет главных». Снимки сложить в `$BB_THREAD_STORAGE`.
- [ ] **Step 5: Запустить `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(pepel): show subthreads against the limit and main threads beside it`.

### Task 7: Документы, манифест, сборка

**Files:**
- Modify: `skills/makosh-pepel/SKILL.md` (раздел «The thread limit», «In the BB window», «Limits»)
- Modify: `PLUGIN_OVERVIEW.md`, `README.md`
- Modify: `package.json` (`version` → `0.2.0`, `bb.description`), запись плагина в корневом `marketplace.json`
- Modify: описание инструмента `pepel_limit_status` и команды `limit` в `server.ts`

- [ ] **Step 1: Переписать тексты.** Что должно быть сказано: лимит считает только треды с родителем; главный тред не ждёт; родитель получает ответ ребёнка без очереди; встроенный лимит хоста Pepel переводит в `auto`, и он остаётся общим потолком; выключенный Pepel оставляет только этот потолок; агентского инструмента для изменения лимита по-прежнему нет. Плагин добавляет в правила каждого треда короткий раздел о лимите субтредов и своих инструментах; он выключается настройкой `agentInstructions`.
- [ ] **Step 2: Проверки.** Run: `npm run check && npm run build && node ../../scripts/check-manifests.mjs`. Expected: все три завершаются с кодом 0.
- [ ] **Step 3: Commit** `docs(pepel): describe the subthread limit; 0.2.0`.

### Task 8: Проверка на живом BB (после согласия владельца на публикацию)

- [ ] **Step 1:** Получить явное «да» владельца на merge в `main`, push и `bb plugin update makosh-pepel`.
- [ ] **Step 2:** После обновления: `bb concurrency-limit status --json` показывает `override: null` у хоста; `bb makosh-pepel limit` печатает `Subthread limit 11` и запись `taken over from the host limit`.
- [ ] **Step 3:** Сценарий владельца: удержать лимит 1, запустить из главного треда два субтреда, чтобы второй встал в очередь с причиной `1 of 1 subthreads running`; первый субтред пишет главному (`bb thread tell`) — главный начинает ход. Вернуть лимит, снять удержание.
- [ ] **Step 4:** `bb plugin logs makosh-pepel` за время сценария не содержит предупреждений обработчика.
