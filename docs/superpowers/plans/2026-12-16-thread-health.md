# Makosh Thread Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Плагин BB, который замечает перегруженный тред, показывает плашку над полем ввода и секцию во вкладке Info и по кнопке переносит работу в новый тред с файлом передачи.

**Architecture:** Чистое ядро (`src/core`) ставит диагноз по снимку треда и ведёт перенос как возобновляемый автомат на портах. Адаптер BB (`src/adapters/bb`) собирает снимок из событий треда и из файла сессии Codex (через host entry на машине треда) и реализует порты. UI (`src/ui`) получает данные и колбэки через props.

**Tech Stack:** TypeScript, React, zod, vitest, `@get-bb/plugin-sdk` 0.6.132.

**Spec:** `2026-12-16-thread-health-design.md` (рядом с этим файлом; в worktree переезжает в `docs/superpowers/specs/`). Точные сигнатуры SDK с номерами строк: `thread-health-recon.md` (рядом), разделы A–D. Исполнитель читает оба.

## Global Constraints

- Каталог `plugins/thread-health`, пакет `bb-plugin-makosh-thread-health`, id `makosh-thread-health`, `bb.name` «Makosh Thread Health», запись `thread-health` в `.bb/plugins.json`.
- `engines`: `bb >=0.49`, `bbPluginSdk >=0.6.132`; devDependency `"@get-bb/plugin-sdk": "0.6.132"`. Образец `package.json`, `tsconfig.json`, vitest и `tests/architecture.test.ts`: `plugins/secrets-guard` (recon A.2–A.5). Точки входа: `./src/adapters/bb/server.ts`, `./src/adapters/bb/app.tsx`, `./src/adapters/bb/host.ts`.
- `src/core`: импорт только `zod` и себя. `src/ui`: `react`, ядро, `@/components`, `@/lib`, `@/hooks`. Никаких `@get-bb/*`, `node:*` в этих слоях; `tests/architecture.test.ts` не ослаблять.
- Файлы сессии провайдера только читаются. Плагин не хранит текст сообщений: в хранилище плагина лежат только числа диагноза и состояние переноса.
- Плагин не добавляет агентских инструментов, инструкций, навыков (`"skills": []`).
- Тексты интерфейса по-русски. Сообщения коммитов по образцу репозитория: `feat(thread-health): …`.
- Размеры считаются в десятичных мегабайтах: 1 МБ = 1 000 000. Размер вложения = длина строки `data:…;base64,…` в символах (столько оно весит в теле запроса).
- Ожидаемые значения в тестах — литералы из этого плана, не вычисленные тем же кодом.
- Фикстуры без настоящих путей, адресов и текста переписки.
- После каждой задачи: `npm run check` в `plugins/thread-health`. Push, установка и обновление плагина в работающем BB — только после явного «да» владельца.
- Работа идёт в главном треде `thread-health: …` со своим worktree от `main` (AGENTS.md, раздел «Threads and worktrees»).

## Review Focus

1. Файл сессии дописывается во время чтения: последняя строка обрезана или не JSON. Сканер пропускает её и возвращает результат по остальным. Тест в задаче 3.
2. Тред не Codex, файл сессии не найден или лежит на недоступной машине. Признак «тяжёлая история» получает `unknown`, диагноз ставится по остальным, ошибки в интерфейсе нет. Тесты в задачах 2 и 6.
3. Кнопка нажата дважды или BB перезапущен посреди переноса. Повторный запуск продолжает сохранённое состояние и не создаёт второй тред. Тест в задаче 5.
4. `handoff-copied.json` называет пути вне хранилищ (`../`, чужой абсолютный путь) или не является корректным JSON. Сверка отклоняет манифест, старый тред не архивируется. Тест в задаче 6.
5. У треда ноль или один ход, либо страница событий началась с середины хода (нет `turn/started`). Статистика не даёт ни `warn`, ни `critical`. Тест в задаче 2.

---

### Task 1: Каркас плагина и запись в каталоге

**Files:**
- Create: `plugins/thread-health/package.json`, `tsconfig.json`, `vitest.config.ts`, `assets/icon.svg`, `PLUGIN_OVERVIEW.md`, `README.md`, `LICENSE`
- Create: `plugins/thread-health/src/adapters/bb/server.ts`, `app.tsx`, `host.ts` (пустые композиции, которые собираются)
- Create: `plugins/thread-health/tests/architecture.test.ts`
- Modify: `marketplace.json` (новая запись в конец), `.bb/plugins.json` (новая запись в конец)

**Interfaces:**
- Produces: собираемый пакет, в который следующие задачи добавляют модули.

- [ ] **Step 1:** Скопировать `tests/architecture.test.ts` из `plugins/secrets-guard` без изменений логики (recon A.5).
- [ ] **Step 2:** Написать `package.json` по образцу secrets-guard с именами из Global Constraints. `description` и `bb.description` одинаковые, до 140 символов: `Shows when a thread is overloaded and moves the work to a new thread with a handoff.` Зависимости: `zod`; dev: SDK, vitest, typescript, react-типы, testing-library как в secrets-guard.
- [ ] **Step 3:** Пустые точки входа: `server.ts` экспортирует плагин без обработчиков, `app.tsx` — `definePluginApp` без регистраций, `host.ts` — `experimental_defineHostEntry` с пустым контрактом (recon A.6–A.8).
- [ ] **Step 4:** `PLUGIN_OVERVIEW.md` по правилам `scripts/check-manifests.mjs` (recon C.1, C.3): без заголовка `#`, таблиц, HTML, картинок; описывает только то, что уже есть. В этой задаче — одна фраза о назначении; дополняется в задаче 8.
- [ ] **Step 5:** Записи в `marketplace.json` и `.bb/plugins.json` по образцу mail (recon C.2): `id: makosh-thread-health`, `displayName` = `bb.name`, `description` = `bb.description`, `subdir: plugins/thread-health`, `ref: main`.
- [ ] **Step 6:** Run: `npm install && npm run check && npm run build` в `plugins/thread-health`; `node ../../scripts/check-manifests.mjs`. Expected: всё проходит, архитектурный тест зелёный.
- [ ] **Step 7:** Commit: `feat(thread-health): scaffold plugin and catalog entry`

---

### Task 2: Диагноз в ядре

**Files:**
- Create: `src/core/types.ts`, `src/core/thresholds.ts`, `src/core/turn-stats.ts`, `src/core/diagnose.ts`
- Test: `tests/core/turn-stats.test.ts`, `tests/core/diagnose.test.ts`

**Interfaces:**
- Produces (`src/core/types.ts`):

```ts
export type SignId = "heavy-history" | "stream-drops" | "context-limit" | "slow-start";
export type Severity = "ok" | "warn" | "critical" | "unknown";
export interface Sign { id: SignId; severity: Severity; value: number | null; warnAt: number; criticalAt: number | null; text: string }
export interface AttachmentBucket { count: number; bytes: number }
export interface AttachmentWeight { totalBytes: number; audio: AttachmentBucket; image: AttachmentBucket; other: AttachmentBucket }
export interface TurnStat { status: "completed" | "failed" | "interrupted" | "running"; streamDrops: number; firstItemDelayMs: number | null }
export interface ContextUsage { usedTokens: number; windowTokens: number; turnsSinceCompaction: number | null }
export interface ThreadSnapshot { attachments: AttachmentWeight | null; turns: TurnStat[]; context: ContextUsage | null }
export interface Diagnosis { status: "healthy" | "attention" | "overloaded"; signs: Sign[]; showBanner: boolean }
export interface ThreadEventLite { seq: number; type: string; createdAt: number; turnStatus?: "completed" | "failed" | "interrupted"; errorCategory?: string; usedTokens?: number; windowTokens?: number }
```

- Produces (`src/core/thresholds.ts`): `export interface Thresholds { heavyWarnBytes: number; heavyCriticalBytes: number; dropsWarn: number; failedTurnsCritical: number; contextWarnPct: number; contextCriticalPct: number; compactionRecentTurns: number; slowStartMs: number; slowStartTurns: number }` и `export const DEFAULT_THRESHOLDS` со значениями `8_000_000, 32_000_000, 3, 2, 85, 95, 5, 45_000, 2`.
- Produces: `buildTurnStats(events: ThreadEventLite[]): { turns: TurnStat[]; context: ContextUsage | null }` — `turns` от старых к новым, не больше трёх последних.
- Produces: `diagnose(snapshot: ThreadSnapshot, thresholds: Thresholds): Diagnosis` — в `signs` всегда четыре записи в порядке `SignId` выше.

Правила, которые тесты и сигнатуры не определяют сами:
- Ход = события от `turn/started` до ближайшего `turn/completed`. События до первого `turn/started` на странице отбрасываются. Ход без `turn/completed` имеет статус `running`.
- `streamDrops` = число `provider/error` с `errorCategory === "stream-disconnected"` внутри хода. `firstItemDelayMs` = `createdAt` первого `item/started` минус `createdAt` `turn/started`; `null`, если `item/started` нет.
- `context`: по последнему `thread/contextWindowUsage/updated`; `turnsSinceCompaction` = число `turn/started` после последнего `thread/compacted`, `null`, если сжатий на странице нет.
- `stream-drops`: `value` = сумма `streamDrops` за ходы в снимке; `warn` при `value >= dropsWarn`; `critical`, если последние `failedTurnsCritical` ходов подряд `failed` и в каждом `streamDrops >= 1`.
- `context-limit`: `value` = процент, округлённый вниз; `warn` при `>= 85`; `critical` при `>= 95` и `turnsSinceCompaction !== null && turnsSinceCompaction < 5`. При `context === null` — `unknown`.
- `slow-start`: `value` = `firstItemDelayMs` последнего хода; `warn`, если у последних `slowStartTurns` ходов задержка `>= slowStartMs`; `critical` не бывает (`criticalAt: null`).
- `heavy-history`: при `attachments === null` — `unknown`.
- `showBanner` = есть `critical` или `warn` не меньше двух. `status`: `overloaded` при `showBanner`, `attention` при ровно одном `warn`, иначе `healthy`. `unknown` тяжестью не считается.

- [ ] **Step 1: Failing tests** — `tests/core/turn-stats.test.ts`:

```ts
it("counts drops and first-item delay per turn", () => {
  const r = buildTurnStats([
    { seq: 1, type: "turn/started", createdAt: 1000 },
    { seq: 2, type: "provider/error", createdAt: 9000, errorCategory: "stream-disconnected" },
    { seq: 3, type: "provider/error", createdAt: 20000, errorCategory: "stream-disconnected" },
    { seq: 4, type: "turn/completed", createdAt: 21000, turnStatus: "failed" },
    { seq: 5, type: "turn/started", createdAt: 30000 },
    { seq: 6, type: "item/started", createdAt: 113000 },
    { seq: 7, type: "turn/completed", createdAt: 120000, turnStatus: "completed" },
  ]);
  expect(r.turns).toEqual([
    { status: "failed", streamDrops: 2, firstItemDelayMs: null },
    { status: "completed", streamDrops: 0, firstItemDelayMs: 83000 },
  ]);
});
it("drops events before the first turn start and keeps a running turn", () => { /* events: provider/error, turn/completed, turn/started → turns: [{status:"running",streamDrops:0,firstItemDelayMs:null}] */ });
it("returns no turns for an empty page", () => { expect(buildTurnStats([])).toEqual({ turns: [], context: null }); });
it("keeps only the last three turns", () => { /* 4 completed turns → length 3 */ });
it("reads context usage and turns since compaction", () => { /* usage 201240/258400, compacted then 2 turn/started → {usedTokens:201240, windowTokens:258400, turnsSinceCompaction:2} */ });
```

`tests/core/diagnose.test.ts`:

```ts
const T = DEFAULT_THRESHOLDS;
const turn = (status: TurnStat["status"], streamDrops = 0, firstItemDelayMs: number | null = 1000): TurnStat => ({ status, streamDrops, firstItemDelayMs });
const weight = (totalBytes: number): AttachmentWeight => ({ totalBytes, audio: { count: 1, bytes: totalBytes }, image: { count: 0, bytes: 0 }, other: { count: 0, bytes: 0 } });
const sev = (d: Diagnosis, id: SignId) => d.signs.find((s) => s.id === id)!.severity;

it("flags the 2026-12-16 incident as overloaded", () => {
  const d = diagnose({ attachments: weight(59_600_000), turns: [turn("completed"), turn("failed", 6, null), turn("failed", 6, null)], context: { usedTokens: 201240, windowTokens: 258400, turnsSinceCompaction: 2 } }, T);
  expect(sev(d, "heavy-history")).toBe("critical");
  expect(sev(d, "stream-drops")).toBe("critical");
  expect(sev(d, "context-limit")).toBe("ok"); // 77%
  expect(d.status).toBe("overloaded");
  expect(d.showBanner).toBe(true);
});
it("is healthy for a quiet thread", () => { /* 0 bytes, 3 completed turns, 40% → every sign "ok", status "healthy", showBanner false */ });
it("heavy history boundaries", () => { /* 7_999_999 → ok; 8_000_000 → warn; 31_999_999 → warn; 32_000_000 → critical */ });
it("stream drops boundaries", () => { /* total 2 → ok; total 3 in one completed turn → warn; last two turns failed with 1 drop each → critical; failed without drops twice → not critical */ });
it("context boundaries", () => { /* 84% → ok; 85% → warn; 95% with turnsSinceCompaction 4 → critical; 95% with 5 → warn; 95% with null → warn */ });
it("slow start needs two turns in a row", () => { /* [1000, 45000] → ok; [45000, 45000] → warn; [45000, null] → ok */ });
it("one warn is attention without a banner, two warns show the banner", () => { /* 8 MB only → attention,false; 8 MB + 85% → overloaded,true */ });
it("unknown inputs do not raise severity", () => { /* attachments null, context null, turns [] → heavy "unknown", context "unknown", others "ok", healthy */ });
it("always returns four signs in SignId order", () => { /* ids equal ["heavy-history","stream-drops","context-limit","slow-start"] */ });
```

- [ ] **Step 2:** Run: `npx vitest run tests/core`. Expected: FAIL, модули не найдены.
- [ ] **Step 3:** Реализовать `buildTurnStats` и `diagnose` по сигнатурам и правилам выше. `text` каждого признака — русская фраза с числом, например `Каждый запрос несёт 59,6 МБ вложений` и `12 обрывов потока за последние ходы`.
- [ ] **Step 4:** Run: `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(thread-health): diagnose overloaded threads in the core`

---

### Task 3: Вес вложений в файле сессии Codex

**Files:**
- Create: `src/core/session-scan.ts`
- Test: `tests/core/session-scan.test.ts`

**Interfaces:**
- Consumes: `AttachmentWeight` из задачи 2.
- Produces: `createSessionScanner(): { pushLine(line: string): void; result(): AttachmentWeight }`. Ядро не читает файл: строки ему подаёт host entry (задача 6).

Правила:
- Каждая строка — отдельный JSON. Строка, которая не разбирается, пропускается.
- Запись с `type === "compacted"` сбрасывает накопленное и считает вложения внутри `payload.replacement_history` (recon: `plugins/context-health/src/analyze.ts:106-110`).
- Запись с `type === "response_item"` прибавляет вложения из `payload`. Остальные типы (`event_msg`, `token_usage_record` и др.) не считаются: они не уходят в запрос.
- Вложение — любое строковое значение на любой глубине, которое начинается с `data:` и содержит `;base64,`. Вид по MIME: `audio/*` → `audio`, `image/*` → `image`, иначе `other`. Размер — длина всей строки.

- [ ] **Step 1: Failing tests:**

```ts
const AUDIO = "data:audio/wav;base64,AAAA";  // 26 символов
const IMAGE = "data:image/png;base64,AAAAAA"; // 28 символов
const item = (output: unknown) => JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", output } });

it("sums attachments by kind", () => {
  const s = createSessionScanner();
  s.pushLine(item([{ type: "input_audio", audio_url: AUDIO }, { type: "input_image", image_url: IMAGE }]));
  expect(s.result()).toEqual({ totalBytes: 54, audio: { count: 1, bytes: 26 }, image: { count: 1, bytes: 28 }, other: { count: 0, bytes: 0 } });
});
it("a compacted record replaces everything before it", () => {
  const s = createSessionScanner();
  s.pushLine(item([{ audio_url: AUDIO }])); s.pushLine(item([{ audio_url: AUDIO }]));
  s.pushLine(JSON.stringify({ type: "compacted", payload: { replacement_history: [{ type: "custom_tool_call_output", output: [{ audio_url: AUDIO }] }] } }));
  s.pushLine(item([{ image_url: IMAGE }]));
  expect(s.result().totalBytes).toBe(54);
  expect(s.result().audio.count).toBe(1);
});
it("ignores event_msg copies of the same output", () => { /* {type:"event_msg",payload:{output:[{audio_url:AUDIO}]}} → totalBytes 0 */ });
it("skips a truncated last line", () => { /* valid item, then item(...).slice(0, 40) → totalBytes 26, no throw */ });
it("counts unknown mime as other and plain text as nothing", () => { /* "data:application/pdf;base64,AA" (30) → other 1/30; "data: not base64" → nothing */ });
it("is empty for an empty file", () => { /* result → all zeros */ });
```

- [ ] **Step 2:** Run: `npx vitest run tests/core/session-scan.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Реализовать `createSessionScanner`.
- [ ] **Step 4:** Run: `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(thread-health): weigh binary attachments in a Codex session`

---

### Task 4: Выжимка журнала и промпты

**Files:**
- Create: `src/core/digest.ts`, `src/core/prompts.ts`
- Test: `tests/core/digest.test.ts`, `tests/core/prompts.test.ts`

**Interfaces:**
- Produces: `export interface DigestEntry { kind: "user" | "assistant" | "command" | "error"; createdAt: number; text: string }`
- Produces: `buildDigest(entries: DigestEntry[], opts: { fieldLimit: number; maxEntries: number }): string` — Markdown; вызывающий передаёт `{ fieldLimit: 4000, maxEntries: 400 }`.
- Produces: `oldAgentPrompt(input: { handoffPath: string }): string`
- Produces: `newAgentPrompt(input: { handoffPath: string | null; digestPath: string | null; oldStorageRoot: string; oldThreadTitle: string }): string`
- Produces: `export const NEW_THREAD_RULES: readonly string[]` — четыре правила из раздела «Перенос», шаг 5 дизайна, дословно.

Правила:
- `buildDigest`: берутся последние `maxEntries` записей, порядок от старых к новым. Текст длиннее `fieldLimit` обрезается и получает хвост ` …[обрезано, было N символов]`. Любая подстрока `data:<mime>;base64,<данные>` заменяется на `[вложение <mime>, N символов]` до обрезки. Для `command` адаптер передаёт только текст команды, без вывода.
- `oldAgentPrompt`: задание написать файл по пути `handoffPath` с разделами: цель; сделано и принято; где остановился; абсолютные пути; точные команды; не проверено; ограничения владельца; «Файлы для переноса» (абсолютные пути в хранилище треда, без которых работу не продолжить). Запрет продолжать саму работу.
- `newAgentPrompt`: если `handoffPath === null`, первым шагом — прочитать `digestPath` и `oldStorageRoot` и написать `handoff.md` в своём хранилище с теми же разделами, ничего не добавляя от себя. Затем всегда: скопировать «Файлы для переноса» в своё хранилище с сохранением относительных путей; каталоги больше 2 ГБ не копировать, а перечислить как пропущенные; написать `handoff-copied.json` в корне своего хранилища в формате `{"copied":[{"from","to","bytes","sha256"}],"skipped":[{"path","bytes"}]}`; после этого продолжать задачу. В конце — `NEW_THREAD_RULES`.

- [ ] **Step 1: Failing tests:**

```ts
it("replaces data urls before truncating", () => {
  const md = buildDigest([{ kind: "assistant", createdAt: 0, text: "см. data:audio/wav;base64," + "A".repeat(5000) + " конец" }], { fieldLimit: 4000, maxEntries: 400 });
  expect(md).toContain("[вложение audio/wav, 5022 символов]");
  expect(md).toContain("конец");
  expect(md).not.toContain("AAAA");
});
it("truncates long fields with the original length", () => { /* text "x".repeat(4001), fieldLimit 4000 → contains "…[обрезано, было 4001 символов]", "x".repeat(4000) present, "x".repeat(4001) absent */ });
it("keeps the last maxEntries in order", () => { /* 3 entries "a","b","c", maxEntries 2 → "b" before "c", no "a" */ });
it("is a valid empty digest for no entries", () => { /* returns a non-empty string that says the journal is empty */ });
```

```ts
it("new agent prompt asks to write the handoff only on the fallback route", () => {
  const withHandoff = newAgentPrompt({ handoffPath: "/s/old/handoff-1000.md", digestPath: null, oldStorageRoot: "/s/old", oldThreadTitle: "t" });
  const fallback = newAgentPrompt({ handoffPath: null, digestPath: "/s/old/thread-health/digest.md", oldStorageRoot: "/s/old", oldThreadTitle: "t" });
  expect(withHandoff).toContain("/s/old/handoff-1000.md");
  expect(withHandoff).not.toContain("digest.md");
  expect(fallback).toContain("/s/old/thread-health/digest.md");
});
it("both prompts carry every rule and the manifest format", () => { /* each of NEW_THREAD_RULES is a substring of newAgentPrompt; contains "handoff-copied.json" and "sha256"; oldAgentPrompt contains "Файлы для переноса" */ });
it("has exactly four rules", () => { expect(NEW_THREAD_RULES).toHaveLength(4); });
```

- [ ] **Step 2:** Run: `npx vitest run tests/core/digest.test.ts tests/core/prompts.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** Run: `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(thread-health): journal digest and handoff prompts`

---

### Task 5: Автомат переноса

**Files:**
- Create: `src/core/transfer-ports.ts`, `src/core/transfer.ts`
- Test: `tests/core/transfer.test.ts`, `tests/core/fakes.ts`

**Interfaces:**
- Consumes: `Diagnosis`, `oldAgentPrompt`, `newAgentPrompt`, `buildDigest`, `DigestEntry`.
- Produces (`src/core/transfer-ports.ts`):

```ts
export type TransferStep = "asking-old" | "spawning" | "waiting-copy" | "archived" | "moved" | "failed";
export interface TransferState {
  threadId: string; step: TransferStep; route: "old-agent" | "new-agent";
  newThreadId: string | null; handoffPath: string | null; digestPath: string | null;
  blockedBy: string[]; error: string | null; startedAt: number; copyDeadlineAt: number | null;
}
export interface ThreadInfo {
  id: string; title: string; busy: boolean; failed: boolean; projectId: string; environmentId: string;
  providerId: string; model: string | null; parentThreadId: string | null; sectionId: string | null;
  hostId: string; storageRoot: string;
}
export interface SpawnArgs { projectId: string; environmentId: string; providerId: string; model: string | null; title: string; prompt: string; parentThreadId: string | null; sectionId: string | null }
export interface CopyVerification { ok: boolean; problems: string[]; skipped: { path: string; bytes: number }[] }
export interface ThreadsPort {
  get(threadId: string): Promise<ThreadInfo>;
  sendPrompt(threadId: string, text: string): Promise<void>;
  waitIdle(threadId: string, timeoutMs: number): Promise<"idle" | "failed" | "timeout">;
  stop(threadId: string): Promise<void>;
  spawn(args: SpawnArgs): Promise<{ threadId: string }>;
  children(threadId: string): Promise<string[]>;
  reparent(childId: string, parentId: string): Promise<void>;
  environmentThreads(environmentId: string): Promise<string[]>;
  archiveCascade(threadId: string): Promise<string[]>;
  archive(threadId: string): Promise<void>;
  digestEntries(threadId: string): Promise<DigestEntry[]>;
}
export interface FilesPort {
  exists(hostId: string, path: string): Promise<boolean>;
  writeText(hostId: string, path: string, text: string): Promise<void>;
  verifyCopies(hostId: string, manifestPath: string, oldRoot: string, newRoot: string): Promise<CopyVerification>;
}
export interface TransferStore { load(threadId: string): Promise<TransferState | null>; save(state: TransferState): Promise<void> }
export interface TransferPorts { threads: ThreadsPort; files: FilesPort; store: TransferStore; now(): number; autoArchive: boolean }
```

- Produces (`src/core/transfer.ts`):
  - `startTransfer(threadId: string, diagnosis: Diagnosis, ports: TransferPorts): Promise<TransferState>`
  - `advanceTransfer(threadId: string, ports: TransferPorts): Promise<TransferState>` — делает один шаг от сохранённого состояния; на конечных шагах (`archived`, `moved`, `failed`) возвращает состояние без действий.
  - `archiveMoved(threadId: string, ports: TransferPorts): Promise<TransferState>` — ручная кнопка «В архив».
  - константы `OLD_AGENT_TIMEOUT_MS = 300_000`, `COPY_TIMEOUT_MS = 1_800_000`.

Поведение:
- `startTransfer`: если состояние уже есть и шаг не `failed`, вернуть его без действий. Повтор после `failed`: если в состоянии есть `newThreadId`, новый тред не создаётся — шаг становится `waiting-copy` с новым сроком; иначе перенос начинается заново. Если тред `busy` — `failed` с `error: "Тред выполняет ход. Остановите его и повторите."`, ничего не отправлять. Маршрут `new-agent`, если у `heavy-history` или `stream-drops` тяжесть `critical`; иначе `old-agent`. Сохранить состояние (`asking-old` или `spawning`) до любых действий.
- Шаг `asking-old`: `sendPrompt` с `oldAgentPrompt({ handoffPath: <storageRoot>/handoff-<startedAt>.md })` (путь уникален для переноса; `startedAt` — число из состояния, на возобновлении то же), `waitIdle(…, OLD_AGENT_TIMEOUT_MS)`. При `timeout` — `stop`, затем `waitIdle(…, STOP_SETTLE_TIMEOUT_MS)` (30 000 мс); если и он `timeout` — перенос `failed` с `error: "Старый тред не остановился. Дождитесь остановки и повторите перенос."`, новый тред не создаётся; `idle` или `failed` — идти дальше. Передача принимается только при исходе первого ожидания `"idle"` и существующем файле `handoffPath` (`files.exists`); при `"failed"` или `"timeout"` файл не проверяется и не принимается, даже если он есть: `handoffPath = null`, `route = "new-agent"`. Старый `handoff.md` и оборванный `stop` файл так не попадают к новому агенту. Перейти к `spawning`.
- Шаг `spawning`: при `handoffPath === null` записать выжимку `buildDigest(await digestEntries(…), { fieldLimit: 4000, maxEntries: 400 })` в `<oldRoot>/thread-health/digest.md`. `spawn` с тем же проектом, окружением, провайдером, моделью, родителем и секцией; `title` = `<старое название> (продолжение)`. Сохранить `newThreadId` сразу после `spawn`, `copyDeadlineAt = now() + COPY_TIMEOUT_MS`, шаг `waiting-copy`.
- Шаг `waiting-copy`: если `<newRoot>/handoff-copied.json` нет и срок не истёк — состояние не меняется, и сбой нового треда (`failed`) этого не меняет: это может быть повторяемая ошибка провайдера. Срок истёк без манифеста — `moved` с `blockedBy: ["Новый тред завершился сбоем"]`, если тред `failed`, иначе `["Новый тред не подтвердил копирование за 30 минут"]`. Манифест есть — `verifyCopies`; если `problems` ровно `["Манифест копирования не читается"]` и срок не истёк — состояние не меняется (файл может дописываться), после срока это причина. Собрать `blockedBy`: каждая строка из `problems`; `Не скопировано: <path> (<N> МБ)` для каждого `skipped`; `Новый тред завершился сбоем`, если тред `failed`; `Окружение не занято новым тредом`, если `environmentThreads` не содержит `newThreadId`; `Автоархивация выключена`, если `!autoArchive`. Каскад в этот список не входит. Список непуст — шаг `moved`, ни `children`, ни `archiveCascade` не вызываются. Пусто — сначала перепривязать `children` к новому треду (кроме самого нового), затем `archiveCascade(threadId)`: если он возвращает хотя бы один тред, кроме самого старого, — шаг `moved`, `blockedBy: ["Архивация заберёт другие треды: <N>"]` (`N` — их число), без `archive`; дети остаются под новым тредом, так и задумано. Иначе `archive`, шаг `archived`. Перепривязка идемпотентна: один вызов `reparent` на каждого ребёнка из `children`. Подтредам, которыми старый тред владеет (lifecycle owner), владельца не сменить, они остаются в каскаде и блокируют архивацию.
- `archiveMoved`: только из шага `moved`. Защита от `newThreadId === null` (`failed`) срабатывает до любых действий. Затем перепривязать `children` к новому треду, потом `archiveCascade`: если архивация заберёт другие треды, шаг остаётся `moved`, `blockedBy` заменяется единственной причиной `["Архивация заберёт другие треды: <N>"]`, без `archive`. Иначе `archive`, шаг `archived`.
- `archiveCascade` (добавлено 2026-12-16 после сверки с SDK): `threads.update` не меняет `lifecycleOwnerThreadId`, поэтому подтреды, которыми старый тред владеет, уходят в архив вместе с ним даже после перепривязки. Порт возвращает треды, которые BB заархивирует вместе с указанным (`experimental_listCascade`, `action: "archive"`).
- Любое исключение порта: шаг `failed`, `error` = сообщение, уже созданный `newThreadId` сохраняется в состоянии.

- [ ] **Step 1:** `tests/core/fakes.ts`: подставные порты в памяти с журналом вызовов (`calls: string[]`), настраиваемыми ответами `waitIdle`, набором существующих файлов и результатом `verifyCopies`.
- [ ] **Step 2: Failing tests** (каждый проверяет конечное состояние и журнал вызовов литералами):

```ts
it("goes straight to a new agent when the history is heavy", /* diagnosis heavy critical → no sendPrompt to old; writes "/s/old/thread-health/digest.md"; spawn prompt contains that path; step "waiting-copy", route "new-agent" */);
it("asks the old agent first when signs are not critical", /* 2 warns, waitIdle "idle", handoff-1000.md exists, waitIdle "idle" → spawn prompt contains "/s/old/handoff-1000.md", no digest written, route "old-agent" */);
it("falls back when the old agent times out", /* waitIdle "timeout" → calls include "stop:old"; handoff missing → digest written, route "new-agent" */);
it("falls back when the old agent's turn fails", /* waitIdle "failed" → no stop; digest written */);
it("refuses a busy thread without sending anything", /* busy true → step "failed", calls [] apart from get */);
it("does not spawn twice when started again or resumed", /* startTransfer twice → one spawn; state saved with newThreadId, advanceTransfer on a fresh ports object sharing the store → still one spawn */);
it("keeps parent and section and never sets the old thread as lifecycle owner", /* SpawnArgs equals {projectId:"p", environmentId:"e", providerId:"codex", model:"m", title:"t (продолжение)", parentThreadId:"par", sectionId:"sec", prompt: expect.any(String)} */);
it("waits while the manifest is missing and the deadline has not passed", /* advance → step stays "waiting-copy", no archive */);
it("marks moved after 30 minutes without a manifest", /* now = startedAt + 1_800_001 → step "moved", blockedBy ["Новый тред не подтвердил копирование за 30 минут"] */);
it("archives when everything checks out and auto-archive is on", /* verify ok, env has new thread, autoArchive true, children ["c1"] → calls end with "reparent:c1->new","archiveCascade:old","archive:old"; step "archived" */);
it("does not archive when auto-archive is off", /* same but autoArchive false → step "moved", blockedBy ["Автоархивация выключена"], no archive */);
it("lists skipped directories and verification problems", /* skipped [{path:"/s/old/large-v3",bytes:4_100_000_000}], problems ["Размер не совпал: a.txt"] → blockedBy ["Размер не совпал: a.txt","Не скопировано: /s/old/large-v3 (4100 МБ)", …] */);
it("moves a plain child and an owned child and does not archive", /* children ["c1","c2"], old thread owns "c2", everything else ok, autoArchive true → both re-parented, then archiveCascade; step "moved", blockedBy ["Архивация заберёт другие треды: 1"], no archive */);
it("moves two plain children and then archives", /* children ["c1","c2"], none owned → both re-parented, archiveCascade, "archive:old"; step "archived" */);
it("archiveMoved refuses when the cascade would take other threads", /* step "moved", the old thread owns "c1" and "c2" → both re-parented, archiveCascade; step "moved", blockedBy ["Архивация заберёт другие треды: 2"], no archive */);
it("archiveMoved archives only from the moved step", /* from "moved" → archived; from "waiting-copy" → unchanged, no archive */);
it("retry after a failure reuses the already spawned thread", /* state failed with newThreadId "new" → startTransfer → step "waiting-copy", no spawn call */);
it("records a port failure and keeps the new thread id", /* archive throws → step "failed", error set, newThreadId "new" */);
```

- [ ] **Step 3:** Run: `npx vitest run tests/core/transfer.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Реализовать `transfer.ts`.
- [ ] **Step 5:** Run: `npm run check`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(thread-health): resumable transfer to a new thread`

---

### Task 6: Host entry и адаптеры BB

**Files:**
- Create: `src/core/copy-manifest.ts`, `src/core/contract.ts`
- Create: `src/adapters/bb/host-contract.ts`, `src/adapters/bb/events.ts`, `src/adapters/bb/threads-port.ts`, `src/adapters/bb/files-port.ts`, `src/adapters/bb/store.ts`
- Modify: `src/adapters/bb/host.ts`, `src/adapters/bb/server.ts`
- Test: `tests/core/copy-manifest.test.ts`, `tests/adapters/events.test.ts`, `tests/adapters/host.test.ts`

**Interfaces:**
- Consumes: всё из задач 2–5.
- Produces (`src/core/copy-manifest.ts`):
  - `parseCopyManifest(json: string): { copied: { from: string; to: string; bytes: number }[]; skipped: { path: string; bytes: number }[] } | null` — `null` для некорректного JSON или формы (zod).
  - `checkManifestPaths(manifest, oldRoot: string, newRoot: string): string[]` — проблемы: `from` вне `oldRoot`, `to` вне `newRoot`, сегмент `..` в любом пути. Сравнение по сегментам пути, не по префиксу строки.
- Produces (`src/core/contract.ts`), zod-схемы RPC:
  - `health.get { threadId } → { diagnosis: Diagnosis; attachments: AttachmentWeight | null; transfer: TransferState | null; bannerHidden: boolean; newThreadTitle: string | null }`
  - `health.dismiss { threadId } → { ok: true }`
  - `transfer.start { threadId } → TransferState`
  - `transfer.archive { threadId } → TransferState`
- Produces (host contract, `src/adapters/bb/host-contract.ts`):
  - `scanSession { sessionId: string; codexHome: string | null } → { found: boolean; attachments: AttachmentWeight | null }`
  - `exists { path } → { exists: boolean }`, `writeText { path, text } → { ok: true }`
  - `verifyCopies { manifestPath, oldRoot, newRoot } → CopyVerification`
- Produces (`src/adapters/bb/events.ts`): `toLite(event: <тип события SDK>): ThreadEventLite | null`, `toDigestEntry(event): DigestEntry | null`, `readTail(sdk, threadId): Promise<ThreadEventLite[]>`.

Решения:
- `host.ts` → `scanSession`: искать `rollout-*<sessionId>.jsonl` под `<codexHome или ~/.codex>/sessions` (образец поиска: `plugins/context-health/src/host.ts:9-27`), читать через `node:readline` построчно без ограничения размера, кормить `createSessionScanner`. Файл не найден — `{ found: false, attachments: null }`.
- `host.ts` → `verifyCopies`: прочитать манифест, `parseCopyManifest`; `null` → `{ ok: false, problems: ["Манифест копирования не читается"], skipped: [] }`. Затем `checkManifestPaths`; затем для каждой записи `stat` обоих файлов: `Нет файла: <to>`, `Размер не совпал: <to>`. `ok` = нет проблем.
- `host.ts` → `writeText`: создаёт родительский каталог; принимает путь только внутри хранилища треда (`storageRootPath`, который сервер передаёт во входе вместе с путём) — иначе ошибка.
- `sessionId` треда: последнее событие `thread/identity`, поле `providerThreadId` (recon B.5). Нет события или провайдер не `codex` — `attachments: null`.
- `readTail`: `events.list` с `order: "desc"`, `types` = `turn/started`, `turn/completed`, `provider/error`, `item/started`, `thread/contextWindowUsage/updated`, `thread/compacted`; страницы по 50, остановиться после четырёх `turn/started` или 400 событий. Фильтр `types` исключает тяжёлые события с выводом; `toLite` берёт из события только поля `ThreadEventLite`.
- `digestEntries`: отдельное чтение, страницы по 20 (в `item/started` бывает base64, recon B.5), не больше 400 записей; из события команды берётся только текст команды.
- `ThreadsPort.get`: `threads.get` + `threads.defaultExecutionOptions` (модель, recon B.4) + `threads.storageLocation`. `sendPrompt` → `threads.send` с `input` из одного текстового элемента и `mode: "start"`. `waitIdle`: `threads.wait` с `timeoutMs`; результат без `matched` трактуется как `timeout`; после ожидания статус уточняется через `threads.get`.
- `store.ts`: `bb.storage.kv`, ключи `transfer:<threadId>` и `dismissed:<threadId>`. Значение `dismissed` — число `critical * 10 + warn` на момент скрытия; `bannerHidden` = сохранённое число не меньше текущего.
- `server.ts`: настройки `bb.settings.define` — девять порогов (по умолчанию `DEFAULT_THRESHOLDS`), `codexHome` (пусто), `autoArchive` (`false`). Результат `scanSession` кэшируется в памяти на 60 секунд на тред. `health.get` при шаге `waiting-copy` вызывает `advanceTransfer` перед ответом. Подписка `experimental_thread.events` (recon B.6) вызывает `bb.rpc.experimental_invalidate` для `health.get` этого треда.
- Ошибка `scanSession` или недоступная машина: `attachments: null`, ответ `health.get` всё равно успешен.

- [ ] **Step 1: Failing tests:**

```ts
// tests/core/copy-manifest.test.ts
it("accepts paths inside both roots", /* from "/s/old/a/b.txt", to "/s/new/a/b.txt" → [] */);
it("rejects traversal and foreign paths", /* to "/s/new/../x" → 1 problem; from "/etc/passwd" → 1 problem; to "/s/newer/a" with newRoot "/s/new" → 1 problem */);
it("returns null for broken json and wrong shape", /* "{" → null; '{"copied":"x"}' → null */);
```

```ts
// tests/adapters/events.test.ts — входы: объекты той же формы, что типы событий SDK
it("maps a stream-disconnected provider error", /* → {seq:9926,type:"provider/error",createdAt:…,errorCategory:"stream-disconnected"} */);
it("maps turn completion status and context usage", /* failed; usedTokens 201240, windowTokens 258400 */);
it("drops unrelated events", /* item/agentMessage/delta → null */);
it("digest entry of a command carries the command text only", /* event with command "ls" and a 1 MB output → text "ls" */);
```

```ts
// tests/adapters/host.test.ts — во временном каталоге (node:os tmpdir), без ~/.codex
it("scanSession streams a rollout file and reports attachments", /* файл из трёх строк задачи 3 → totalBytes 54 */);
it("scanSession reports not found", /* → {found:false, attachments:null} */);
it("verifyCopies passes when files and sizes match", /* ok true */);
it("verifyCopies reports a size mismatch, a missing file and a broken manifest", /* три отдельных случая с точными строками проблем */);
it("writeText refuses a path outside the storage root", /* rejects */);
```

- [ ] **Step 2:** Run: `npx vitest run tests/core/copy-manifest.test.ts tests/adapters`. Expected: FAIL.
- [ ] **Step 3:** Реализовать ядро (`copy-manifest.ts`, `contract.ts`), затем `host.ts`, адаптеры, композицию `server.ts` по образцу `plugins/secrets-guard/src/adapters/bb/server.ts` (recon A.6) и `plugins/context-health/src/server.ts` для вызова host entry (recon A.8).
- [ ] **Step 4:** Run: `npm run check && npm run build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(thread-health): BB adapters, host entry and RPC`

---

### Task 7: Плашка и секция Info

**Files:**
- Create: `src/ui/health-banner.tsx`, `src/ui/health-section.tsx`, `src/ui/sign-table.tsx`, `src/ui/transfer-status.tsx`, `src/ui/format.ts`
- Modify: `src/adapters/bb/app.tsx`
- Test: `tests/ui/health-banner.test.tsx`, `tests/ui/health-section.test.tsx`, `tests/ui/format.test.ts`

**Interfaces:**
- Consumes: `Diagnosis`, `AttachmentWeight`, `TransferState`, RPC-контракт задачи 6.
- Produces:
  - `HealthBanner(props: { diagnosis: Diagnosis; transfer: TransferState | null; hidden: boolean; newThreadTitle: string | null; onTransfer(): void; onDismiss(): void; onArchive(): void; onOpenInfo(): void })` — возвращает `null`, если нечего показывать.
  - `HealthSection(props: { diagnosis: Diagnosis; attachments: AttachmentWeight | null; transfer: TransferState | null; newThreadTitle: string | null; onTransfer(): void; onArchive(): void })`
  - `formatMb(bytes: number): string` — `59_600_000 → "59,6 МБ"`, `8_000_000 → "8 МБ"`, `999 → "0 МБ"`.
  - `stepLabel(step: TransferStep): string`.

Поведение:
- Плашка видна, если идёт или закончился перенос (`transfer !== null`), либо `diagnosis.showBanner && !hidden`.
- Без переноса: заголовок из текстов двух самых тяжёлых признаков, строка «Стоит продолжить в новом треде с передачей.», кнопки «Перенести в новый тред», «Подробнее», «Скрыть». «Подробнее» раскрывает `SignTable` внутри плашки и вызывает `onOpenInfo`.
- Шаги `asking-old`, `spawning`, `waiting-copy`: подпись шага, кнопки переноса нет (защита от двойного нажатия).
- `moved`: «Работа перенесена в «<название>». Старый тред не заархивирован:» и список `blockedBy`; кнопка «В архив».
- `failed`: текст `error` и кнопка «Повторить перенос».
- Секция Info всегда показывает статус («Здоров», «Нужно внимание», «Перегружен»), `SignTable` (признак, значение, порог; `unknown` → «нет данных»), разбивку вложений по видам, состояние переноса.
- `app.tsx`: `app.composer.customize({ id, scopes: ["thread"], banners: [{ id, chrome: "card", component }] })`; тред из `useComposer().scope` (recon B.1, образец `plugins/secrets-guard/src/adapters/bb/app.tsx:45-46,112-130`). Секция: `experimental_threadInfoSection({ id, group: experimental_THREAD_INFO_SECTION_GROUPS.related, component })` (образец `plugins/mail/app.tsx:5190-5207`). Данные: `experimental_useRpcQuery` на `health.get`, действия через `experimental_useRpcMutation`. `onOpenInfo`: `experimental_useAppPanel().selectTab({ kind: "info" })`, если вкладка открыта; иначе ничего (recon D).
- Компоненты дизайн-системы — из `@/components`; способ подключения как в secrets-guard.

- [ ] **Step 1: Failing tests** (testing-library):

```tsx
it("renders nothing for a healthy thread", /* showBanner false, transfer null → container empty */);
it("shows the reason and the transfer button", /* incident diagnosis → text "59,6 МБ" visible; button "Перенести в новый тред" calls onTransfer once */);
it("stays hidden after dismissal", /* hidden true → empty */);
it("hides the transfer button while a transfer runs", /* step "waiting-copy" → no button "Перенести в новый тред", step label visible */);
it("lists why the old thread was not archived and offers the archive button", /* step "moved", blockedBy ["Автоархивация выключена"] → text visible, button "В архив" calls onArchive */);
it("offers a retry after a failure", /* step "failed", error "x" → "x" visible, button "Повторить перенос" */);
it("section shows 'нет данных' for unknown signs and the attachment breakdown", /* heavy unknown → "нет данных"; audio 266 / 59_600_000 → "266" and "59,6 МБ" */);
it("formats megabytes with a comma", /* three literals above */);
```

- [ ] **Step 2:** Run: `npx vitest run tests/ui`. Expected: FAIL.
- [ ] **Step 3:** Реализовать компоненты и регистрацию в `app.tsx`.
- [ ] **Step 4:** Run: `npm run check && npm run build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(thread-health): composer banner and thread Info section`

---

### Task 8: Описание, проверка в браузере и живая проверка

**Files:**
- Modify: `plugins/thread-health/PLUGIN_OVERVIEW.md`, `README.md`, `marketplace.json` (если изменилось описание)
- Create: `docs/superpowers/specs/2026-12-16-thread-health-design.md`, `docs/superpowers/plans/2026-12-16-thread-health.md` (перенос из хранилища треда)

- [ ] **Step 1:** Дописать `PLUGIN_OVERVIEW.md`: что показывает, четыре признака и пороги, что делает кнопка, что автоархивация по умолчанию выключена и почему, что «тяжёлая история» считается только для Codex, что плагин читает файл сессии и не меняет его, что наружу ничего не уходит. Только сделанное.
- [ ] **Step 2:** Run: `node ../../scripts/check-manifests.mjs`. Expected: без ошибок.
- [ ] **Step 3:** Проверка интерфейса в браузере (навык `bb-plugin-authoring`, раздел о `bb plugin dev`; на стенде, не в работающем BB владельца): плашка и секция на ширине окна 1440 и 900 пикселей, раскрытая таблица признаков, шаги переноса, состояние `moved` с тремя причинами, `failed`. Проверить отступы, перенос длинных причин, фокус и нажатие кнопок с клавиатуры. Снимки сохранить в хранилище треда.
- [ ] **Step 4:** Проверка переноса на стенде с подставным тредом: тяжёлая история (файл сессии с вложениями на 33 МБ) → плашка → перенос запасным путём → манифест → состояние `moved` с причиной «Автоархивация выключена».
- [ ] **Step 5:** Run: `npm run check && npm run build`. Expected: PASS.
- [ ] **Step 6:** Commit: `docs(thread-health): overview, design and plan`
- [ ] **Step 7:** Доложить владельцу: что проверено и чем, что не проверено. Не проверено по определению: архивация треда, делящего окружение с другим тредом (дизайн, шаг 7) — для неё нужны пробные треды в пробном worktree в работающем BB и явное «да» владельца. До этого `autoArchive` остаётся `false`.

## Self-Review

- Покрытие дизайна: диагноз и пороги — задача 2; файл сессии — задачи 3 и 6; выжимка и правила — задача 4; перенос, копирование, архив, родитель и подтреды — задачи 5 и 6; плашка и секция Info — задача 7; каталог и описание — задачи 1 и 8; ограничения приватности — Global Constraints и задача 6.
- Отступление от дизайна, согласованное в плане: «Подробнее» раскрывает таблицу в плашке и выбирает вкладку Info, только если она уже открыта (SDK не открывает её сам).
- Review Focus: пункты 1–5 закреплены тестами в задачах 3, 2/6, 5, 6, 2.
