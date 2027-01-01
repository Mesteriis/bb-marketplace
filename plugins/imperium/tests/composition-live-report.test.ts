import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { createLiveEvidence } from "../src/adapters/bb/live-evidence.ts";
import { liveForTransfer } from "../src/core/storage/export/live.ts";
import { bindLiveAttempt, readLive, readLiveShot, recordLiveReport, saveLiveUnchecked } from "../src/core/storage/live-store.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { changedBasis, png, seedLive, sha256 } from "./support/live-store.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

let db: TestStorage | undefined;
afterEach(() => db?.close());

function world() {
  const storage = db = createTestStorage();
  const { port } = storage;
  expect(runMigrations({ holdBreaking: false, port, host: storage.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
  const uow = createUnitOfWork(port, () => null);
  const { at, taskId, whole } = seedLive(port, "r");
  expect(uow.run(tx => bindLiveAttempt(tx, at, [{ id: "R1", level: "окно" }, { id: "R2", level: "запуск" }])))
    .toEqual({ ok: true, value: true });
  const machine = createLiveEvidence(uow);
  const shot = { id: "shot-r", attemptId: at.attemptId, sha256, png: Buffer.from(png, "base64") };
  return { port, at, uow, taskId, machine, shot, whole };
}

const screen = { id: "R1", state: "pass", did: "Нажал кнопку", saw: "Открылась форма", shot: "shot-r" } as const;
const service = { id: "R2", state: "unchecked", reason: "Нет стенда службы" } as const;

it.each(["pass", "fail"] as const)("итог запуска %s требует действия после готовности", state => {
  const { at, uow, taskId, machine } = world();
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  const rows = [{ id: "R1", state: "unchecked", reason: "Нет браузера" }, { id: "R2", state, did: "Открыл", saw: "Ответ" }] as const;
  expect(uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, rows)))
    .toEqual({ ok: true, value: { ok: false, reason: "action_required", id: "R2" } });
});

it("после нового запуска снимок и действия прошлого запуска теряют силу", () => {
  const { at, port, uow, taskId, machine, shot } = world();
  const save = (row: Parameters<typeof recordLiveReport>[3][number] = screen) => uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, [row, service]));
  expect(machine.begin(at, "first")).toBe(true);
  expect(machine.ready(at, "first")).toBe(true);
  expect(machine.act(at, "first", "browser")).toBe(true);
  expect(machine.shot(at, "first", shot)).toBe(true);
  expect(machine.begin(at, "second")).toBe(true);
  expect(port.get("SELECT ready FROM live_run")).toEqual({ ready: 0 });
  expect(port.all("SELECT id FROM live_shot")).toEqual([]);
  expect(machine.ready(at, "first")).toBe(false);
  expect(machine.ready(at, "second")).toBe(true);
  expect(machine.act(at, "first", "browser")).toBe(false);
  expect(machine.shot(at, "first", shot)).toBe(false);
  expect(machine.act(at, "second", "http")).toBe(true);
  expect(save()).toEqual({ ok: true, value: { ok: false, reason: "browser_action_required", id: "R1" } });
  expect(machine.act(at, "second", "browser")).toBe(true);
  expect(save()).toEqual({ ok: true, value: { ok: false, reason: "shot_unavailable", id: "R1" } });
  expect(machine.shot(at, "second", { ...shot, id: "new-shot" })).toBe(true);
  expect(save({ ...screen, shot: "new-shot" })).toEqual({ ok: true, value: { ok: true, repeated: false } });
});

it("проверяет полноту и готовность, а точный повтор возвращает тот же отчёт", () => {
  const { port, at, uow, taskId, machine, shot } = world();
  const save = (rows: Parameters<typeof recordLiveReport>[3]) => uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, rows));
  expect(save([screen])).toEqual({ ok: true, value: { ok: false, reason: "missing_requirement", id: "R2" } });
  expect(save([screen, screen, service])).toEqual({ ok: true, value: { ok: false, reason: "duplicate_requirement", id: "R1" } });
  expect(save([screen, { id: "R2", state: "unchecked" }])).toEqual({ ok: true, value: { ok: false, reason: "not_ready", id: "R1" } });
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  expect(machine.act(at, "launch", "browser")).toBe(true);
  expect(save([screen, service])).toEqual({ ok: true, value: { ok: false, reason: "shot_unavailable", id: "R1" } });
  expect(machine.shot(at, "launch", shot)).toBe(true);
  expect(save([screen, { id: "R2", state: "unchecked" }])).toEqual({ ok: true, value: { ok: false, reason: "missing_reason", id: "R2" } });
  expect(save([screen, { id: "R2", state: "fail", did: "Открыл" }])).toEqual({ ok: true, value: { ok: false, reason: "missing_observation", id: "R2" } });
  expect(save([screen, service])).toEqual({ ok: true, value: { ok: true, repeated: false } });
  expect(save([screen, service])).toEqual({ ok: true, value: { ok: true, repeated: true } });
  expect(save([{ ...screen, saw: "Другое окно" }, service])).toEqual({ ok: true, value: { ok: false, reason: "report_recorded" } });
  expect(readLive(port, "r")).toEqual({ ...at, rows: [screen, service] });
  expect(readLiveShot(port, "r", "shot-r")).toEqual({ id: "shot-r", sha256, png });
  expect(readLiveShot(port, "other", "shot-r")).toBeUndefined();
});

it("смена основания или попытки отсекает отчёт и данные машины", () => {
  const { port, at, uow, taskId, machine, shot, whole } = world();
  const save = () => uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, [screen, service]));
  expect(machine.shot(at, "launch", { ...shot, attemptId: "foreign" })).toBe(false);
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  whole(changedBasis);
  expect(save()).toEqual({ ok: true, value: { ok: false, reason: "live_attempt_required" } });
  expect(machine.ready(at, "launch")).toBe(false);
  expect(machine.shot(at, "launch", shot)).toBe(false);
  whole();
  port.run("UPDATE task SET current_attempt_id=NULL WHERE id=?", [taskId]);
  expect(save()).toEqual({ ok: true, value: { ok: false, reason: "live_attempt_required" } });
  expect(machine.shot(at, "launch", shot)).toBe(false);
  expect(readLive(port, "r")).toBeUndefined();
});

it("старый снимок нельзя прочитать после новой общей проверки даже без нового отчёта", () => {
  const { port, at, uow, taskId, machine, shot, whole } = world();
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  expect(machine.shot(at, "launch", shot)).toBe(true);
  expect(machine.act(at, "launch", "browser")).toBe(true);
  expect(uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, [screen, service])))
    .toEqual({ ok: true, value: { ok: true, repeated: false } });
  whole(changedBasis);
  expect(readLive(port, "r")?.rows).toHaveLength(2);
  expect(readLiveShot(port, "r", "shot-r")).toBeUndefined();
  expect(liveForTransfer(port, "r")).toEqual({});
});

it("несданная приёмка даёт только причины без снимков, даже если машина успела сохранить снимок", () => {
  const { port, at, uow, machine, shot } = world();
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  expect(machine.shot(at, "launch", shot)).toBe(true);
  port.run("UPDATE execution_attempt SET execution_state='stopped' WHERE id=?", [at.attemptId]);
  expect(uow.run(tx => saveLiveUnchecked(tx, at, "Срок истёк"))).toEqual({ ok: true, value: true });
  expect(readLive(port, "r")?.rows).toEqual([
    { id: "R1", state: "unchecked", reason: "Срок истёк" },
    { id: "R2", state: "unchecked", reason: "Срок истёк" },
  ]);
  expect(readLiveShot(port, "r", "shot-r")).toBeUndefined();
});

it("предел PNG проверяется отдельно от общего размера снимков заявки", () => {
  const { port, at, machine, shot } = world();
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  const bytes = Buffer.alloc(524_288);
  shot.png.copy(bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(machine.shot(at, "launch", { ...shot, png: Buffer.alloc(524_289) })).toBe(false);
  expect(machine.shot(at, "launch", { ...shot, png: bytes })).toBe(false);
  for (const id of ["one", "two", "three", "four", "five", "six"]) {
    expect(machine.shot(at, "launch", { id, attemptId: at.attemptId, png: bytes, sha256 })).toBe(true);
  }
  expect(machine.shot(at, "launch", { ...shot, id: "seventh" })).toBe(false);
  expect(port.get("SELECT count(*) AS shots,sum(bytes) AS bytes FROM live_shot")).toEqual({ shots: 6, bytes: 3_145_728 });
});

it("снимок другой текущей попытки не закрывает требование окна", () => {
  const { port, at, uow, taskId, machine, shot } = world();
  const other = seedLive(port, "other");
  expect(uow.run(tx => bindLiveAttempt(tx, other.at, [{ id: "R1", level: "окно" }]))).toEqual({ ok: true, value: true });
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  expect(machine.begin(other.at, "launch")).toBe(true);
  expect(machine.ready(other.at, "launch")).toBe(true);
  expect(machine.shot(other.at, "launch", { ...shot, attemptId: other.at.attemptId })).toBe(true);
  expect(machine.act(at, "launch", "browser")).toBe(true);
  expect(uow.run(tx => recordLiveReport(tx, taskId, at.attemptId, [screen, service])))
    .toEqual({ ok: true, value: { ok: false, reason: "shot_unavailable", id: "R1" } });
});
