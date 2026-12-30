// P6A-10b: чтение и запись ролей, профилей, ревизий и источников на настоящей базе. Условные обновления меняют ровно одну
// строку либо не меняют ничего (карточка, выход (9)).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { createCleaner, bindCleaner } from "./sanitizer.ts";
import {
  insertProfile, insertRevision, insertRole, latestRevision, listRoles, publishDraft, publishProfile, readProfile, readRevision,
  readRole, readSource, replaceDraft, roleKeyTaken, touchProfile, writeSource,
} from "./profiles.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "./unit-of-work.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const AUDIT = { at: 100, by: "owner" };
const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const run = <T>(fn: (tx: Tx) => T): T => {
  let value: T | undefined;
  const done = uow.run((tx) => void (value = fn(tx)));
  if (!done.ok) throw new Error(`${done.error.code} ${done.error.reason ?? done.error.message}`);
  return value as T;
};
const profile = (tx: Tx) => insertProfile(tx, { id: "pf1", name: "Механик-1", slug: "p-1", department: "mechanicus" }, AUDIT);
const draft = (tx: Tx, id = "rv1", revNo = 1, supersedes: string | null = null) =>
  insertRevision(tx, { id, profile_id: "pf1", rev_no: revNo, content_hash: H1, supersedes_rev: supersedes, body: { id, state: "draft" } }, AUDIT);

describe("роли", () => {
  it("запись и чтение; занятость по ключу имени; перечень по имени, затем по идентификатору", () => {
    run((tx) => {
      insertRole(tx, { id: "r2", name: "Б", nameKey: "б", department: "hq", permissions: ["task.view"] }, AUDIT);
      insertRole(tx, { id: "r1", name: "А", nameKey: "а", department: "mechanicus", permissions: ["workspace.write", "task.view"] }, AUDIT);
    });
    expect(run((tx) => readRole(tx, "r1"))).toEqual({ id: "r1", name: "А", department: "mechanicus", permissions: ["workspace.write", "task.view"], rev: 1 });
    expect(run((tx) => readRole(tx, "nope"))).toBeUndefined();
    expect(run((tx) => [roleKeyTaken(tx, "а"), roleKeyTaken(tx, "в")])).toEqual([true, false]);
    expect(run((tx) => listRoles(tx).map((role) => role.id))).toEqual(["r1", "r2"]);
  });
});

describe("профиль, ревизия, источник", () => {
  it("новый профиль: ревизия записи 1, вид specialist, описание пустое, не в архиве, без публикации", () => {
    run(profile);
    expect(run((tx) => readProfile(tx, "pf1"))).toEqual({ id: "pf1", name: "Механик-1", slug: "p-1", department: "mechanicus", archived: false, current_published_rev: null, rev: 1 });
    expect(st.port.get("SELECT description, kind, created_at, created_by FROM agent_profile")).toEqual({ description: "", kind: "specialist", created_at: 100, created_by: "owner" });
  });

  it("черновик: запись, последняя по номеру, источник заменяется", () => {
    run((tx) => (profile(tx), draft(tx), draft(tx, "rv2", 2, "rv1")));
    expect(run((tx) => latestRevision(tx, "pf1"))).toMatchObject({ id: "rv2", rev_no: 2, state: "draft", supersedes_rev: "rv1", content_hash: H1 });
    expect(run((tx) => readRevision(tx, "rv1"))).toMatchObject({ id: "rv1", body: { id: "rv1", state: "draft" } });
    run((tx) => writeSource(tx, { revisionId: "rv1", roleId: "r1", tools: ["result.report"], hostId: "h1", model: { provider_id: "p1", model_id: "m1" } }, AUDIT));
    run((tx) => writeSource(tx, { revisionId: "rv1", roleId: "r2", tools: [], hostId: "h2", model: { provider_id: "p2", model_id: "m2" } }, { at: 200, by: "owner" }));
    expect(run((tx) => readSource(tx, "rv1"))).toEqual({ revisionId: "rv1", roleId: "r2", tools: [], hostId: "h2", model: { provider_id: "p2", model_id: "m2" } });
    expect(run((tx) => readSource(tx, "rv2"))).toBeUndefined();
  });

  it("условные обновления: неверное прежнее значение — false и ничего не изменено", () => {
    run((tx) => (profile(tx), draft(tx)));
    const changed = (fn: (tx: Tx) => boolean) => run(fn);
    expect(changed((tx) => replaceDraft(tx, { id: "rv1", profileId: "pf1", fromHash: H2, hash: H2, body: { x: 1 } }, AUDIT))).toBe(false);
    expect(changed((tx) => replaceDraft(tx, { id: "rv1", profileId: "pf2", fromHash: H1, hash: H2, body: { x: 1 } }, AUDIT))).toBe(false);
    expect(changed((tx) => publishDraft(tx, { id: "rv1", profileId: "pf1", hash: H2, body: { state: "published" } }, AUDIT))).toBe(false);
    expect(changed((tx) => publishProfile(tx, { id: "pf1", fromRev: 2, fromPublished: null, revisionId: "rv1" }, AUDIT))).toBe(false);
    expect(changed((tx) => publishProfile(tx, { id: "pf1", fromRev: 1, fromPublished: "rv0", revisionId: "rv1" }, AUDIT))).toBe(false);
    expect(changed((tx) => touchProfile(tx, { id: "pf1", fromRev: 9 }, AUDIT))).toBe(false);
    expect(run((tx) => [readProfile(tx, "pf1")!.rev, readRevision(tx, "rv1")!.state])).toEqual([1, "draft"]);
  });

  it("верное прежнее значение — ровно одна строка: черновик опубликован, указатель и ревизия записи сдвинуты", () => {
    run((tx) => (profile(tx), draft(tx)));
    expect(run((tx) => replaceDraft(tx, { id: "rv1", profileId: "pf1", fromHash: H1, hash: H2, body: { x: 1 } }, AUDIT))).toBe(true);
    expect(run((tx) => touchProfile(tx, { id: "pf1", fromRev: 1 }, AUDIT))).toBe(true);
    expect(run((tx) => publishDraft(tx, { id: "rv1", profileId: "pf1", hash: H2, body: { state: "published" } }, AUDIT))).toBe(true);
    expect(run((tx) => publishProfile(tx, { id: "pf1", fromRev: 2, fromPublished: null, revisionId: "rv1" }, AUDIT))).toBe(true);
    expect(run((tx) => readProfile(tx, "pf1"))).toMatchObject({ rev: 3, current_published_rev: "rv1" });
    expect(run((tx) => readRevision(tx, "rv1"))).toMatchObject({ state: "published", content_hash: H2, body: { state: "published" } });
    // Опубликованную строку не меняет уже и само хранилище.
    expect(run((tx) => replaceDraft(tx, { id: "rv1", profileId: "pf1", fromHash: H2, hash: H1, body: {} }, AUDIT))).toBe(false);
  });

  it("тело ревизии — под сторожем очистки: известное значение отклоняет запись", () => {
    const refuse = (): never => {
      throw new Error("sensitive_payload");
    };
    const cleaner = createCleaner({ text: (v) => v, record: (v) => v, dirty: (v) => JSON.stringify(v).includes("SECRET"), holds: () => false }, refuse);
    run(profile);
    const attempt = () => run((tx) => {
      bindCleaner(tx, cleaner);
      insertRevision(tx, { id: "rv1", profile_id: "pf1", rev_no: 1, content_hash: H1, supersedes_rev: null, body: { purpose: "SECRET" } }, AUDIT);
    });
    expect(attempt).toThrow(/sensitive_payload/);
    expect(st.port.all("SELECT id FROM agent_profile_revision")).toEqual([]);
  });
});
