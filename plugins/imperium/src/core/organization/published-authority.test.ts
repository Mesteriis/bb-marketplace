// P6A-12 (1а): права берутся только из проверенного тела опубликованной ревизии своего профиля.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { publishedRevision, seedProfile, seedRevision, type RevisionRow } from "../../../tests/support/profile-kit.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { readAuthority } from "./published-authority.ts";
import { contentHash } from "./revision.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

const REVISION = publishedRevision("r1", "p1", ["task.update", "history.view"]);
const seed = (row: RevisionRow = {}, kind = "specialist") => {
  seedProfile(st.port, "p1", kind);
  seedRevision(st.port, REVISION, row);
};

describe("readAuthority", () => {
  it("опубликованная целая ревизия: профиль, вид профиля и действия тела", () => {
    seed({}, "commissar");
    expect(readAuthority(st.port, "r1")).toEqual({ profileId: "p1", kind: "commissar", actions: ["task.update", "history.view"] });
  });

  it.each([
    ["черновик", { state: "draft" }],
    ["проверенная", { state: "validated" }],
    ["архивная", { state: "archived" }],
    ["тело не сходится с хэшем", { body: JSON.stringify({ ...REVISION, authority: { ...REVISION.authority, permissions: [{ action: "task.create" }] } }) }],
    ["тело не проходит схему", { body: "{}" }],
    ["тело не JSON", { body: "не JSON" }],
    ["тело — не объект", { body: "null" }],
    ["столбец профиля иной, чем в теле", { profileColumn: "p2" }],
  ] as const)("%s — прав нет", (_name, row) => {
    seedProfile(st.port, "p2");
    seed(row);
    expect(readAuthority(st.port, "r1")).toBeUndefined();
  });

  it("тело переписано вместе со своим полем хэша, столбец прежний — прав нет", () => {
    const forged = { ...REVISION, authority: { ...REVISION.authority, permissions: [{ action: "task.create" }] } };
    seed({ body: JSON.stringify({ ...forged, content_hash: contentHash(forged as typeof REVISION) }) });
    expect(readAuthority(st.port, "r1")).toBeUndefined();
  });

  it("строки ревизии нет — прав нет", () => {
    seed();
    expect(readAuthority(st.port, "r2")).toBeUndefined();
  });

  it("строки профиля нет — прав нет", () => {
    seedRevision(st.port, REVISION);
    expect(readAuthority(st.port, "r1")).toBeUndefined();
  });

  it("отказ самого читателя не перехватывается", () => {
    const broken = { get: () => { throw new Error("disk"); }, all: () => [] };
    expect(() => readAuthority(broken, "r1")).toThrow("disk");
  });
});
