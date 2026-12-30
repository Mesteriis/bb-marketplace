// P3C-06, приёмка 06-1 (первая часть): собранный корень на настоящей одиночной базе. Ключ и подписи — из `src/ui/owner`,
// сервер проверяет их своей криптографией.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createEntityIds } from "../src/adapters/bb/ids.ts";
import { ownerSubject } from "../src/composition/owner-wiring.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { randomSeed } from "../src/ui/owner/crypto.ts";
import { signApproval } from "../src/ui/owner/sign-approval.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import type { TransportsHost } from "./support/transports-host.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

describe("криптография сервера в строке корня", () => {
  it("команда панели доходит до обработчика допуска узла", async () => {
    const t = await owned();
    const body = t.command("node.admit_local", { scope: { node: meta(t.h, "node_id") }, payload: { fingerprint: "b".repeat(64) } });
    expect(t.run(body)).toMatchObject({ status: "rejected", error: { code: "fingerprint_mismatch" } });
  });

  it("с загрузчиком самого корня команда владельца исполняется", async () => {
    const t = await owned({ loadSnapshot: imperiumParts.loadSnapshot });
    expect(t.run(t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } }))).toMatchObject({ status: "ok" });
  });

  /** Приёмка в режиме фразы: единственная команда, чью подпись проверяет корень. */
  const accepting = async (parts: Parameters<typeof owned>[0] = {}) => {
    const t = await owned(parts);
    sql(t.h).run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner.confirm_mode', 'phrase', 1, 1, 'seed')");
    const body = t.command("task.accept", { scope: { task: "нет", project: "p1", campaign: "c1" }, expected_rev: 1 });
    return { t, body };
  };

  it("без серверной части фразу проверить нечем: приёмка отклоняется до обработчика", async () => {
    const { t, body } = await accepting({ subject: ownerSubject({ crypto: null, actorIdOf: undefined, attestedProviders: () => [] }) });
    expect(t.run(body)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "unconfigured" } } });
  });

  it("подпись чужим ключом — отказ", async () => {
    const { t, body } = await accepting();
    const issued = t.boundary.evidence("rpc", { proof: signApproval(body, randomSeed(), {
      credentialId: "owner-1", clusterId: meta(t.h, "instance_uuid"), nodeId: meta(t.h, "node_id"), now: Date.now(),
    }) });
    expect(issued.ok && t.application.execute(body, issued.evidence)).toMatchObject({ error: { params: { reason: "bad_signature" } } });
  });
});

describe("генератор идентификаторов строки корня (T736-03)", () => {
  const entityIds = (h: TransportsHost) => [
    ...sql(h).all<{ id: string }>("SELECT id FROM task"), ...sql(h).all<{ id: string }>("SELECT id FROM event WHERE action = 'task.create'"),
  ].map((row) => row.id);

  it("в рабочей сборке идентификаторы задачи и события — ULID, а не UUID", async () => {
    const t = await owned();
    const result = t.run(t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } }));
    expect(result).toMatchObject({ status: "ok" });
    const ids = entityIds(t.h);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(result.entity_refs.map((ref) => ref.id)).toContain(ids[0]);
    expect(result.event_id).toBe(ids[1]);
  });

  it("с подменёнными часами и байтами идентификаторы ответа — ровно эти значения", async () => {
    let calls = 0;
    const newId = createEntityIds(() => 0, (size) => new Uint8Array(size).fill(++calls));
    const t = await owned({ newId });
    const before = calls;
    const result = t.run(t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } }));
    expect(result).toMatchObject({ status: "ok" });
    const known = () => Array.from({ length: calls - before }, (_, i) => createEntityIds(() => 0, (size) => new Uint8Array(size).fill(before + i + 1))());
    expect(known()).toEqual(expect.arrayContaining([...entityIds(t.h), result.event_id]));
    const task = sql(t.h).get<{ id: string }>("SELECT id FROM task")!.id;
    const assigned = t.run(t.command("task.assign", {
      scope: { task }, payload: { profile_revision_id: "rev-1", assignee_node_id: meta(t.h, "node_id") }, expected_rev: 1,
    }));
    expect(assigned).toMatchObject({ status: "ok" });
    const assignment = sql(t.h).get<{ id: string }>("SELECT id FROM assignment")!.id;
    expect(known()).toEqual(expect.arrayContaining([assignment, assigned.event_id]));
  });

  it("сбой источника при создании задачи: успеха нет, задач и событий не прибавилось", async () => {
    let broken = false;
    const ids = createEntityIds(() => Date.now());
    const t = await owned({ newId: () => { if (broken) throw new Error("source"); return ids(); } });
    const events = () => sql(t.h).all("SELECT seq FROM event").length;
    const before = events();
    broken = true;
    expect(t.run(t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } })).status).not.toBe("ok");
    expect([sql(t.h).all("SELECT id FROM task").length, events()]).toEqual([0, before]);
  });
});
