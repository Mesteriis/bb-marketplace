// @vitest-environment jsdom
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import { startStorage } from "../../src/adapters/bb/storage-start.ts";
import { developmentPipeline } from "../../src/core/orchestration/pipeline/builtin-development.ts";
import { createRun, saveVersion } from "../../src/core/orchestration/pipeline/store.ts";
import { initIdentity } from "../../src/core/storage/instance-identity.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { Board } from "../../src/ui/pipeline/board.tsx";
import { pipelinePort } from "../../src/ui/rpc/pipeline-port.ts";
import { host, KDF, meta, start, unloadAll } from "../support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(async () => { unmountAll(); await unloadAll(); });
afterAll(disposeStorageHosts);

function seedAt24(h: ReturnType<typeof host>) {
  const sql = createHostSql(h.storageHost.storage);
  const by = { actor: "seed", now: 100 };
  const definition = developmentPipeline(family => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
  const old = startStorage({ ...sql, defs: MIGRATION_DEFS.filter(item => item.version <= 24), now: () => 10, backup: null, quarantine: null, register: () => undefined });
  if (!old.ok) throw new Error(old.error.message);
  expect(initIdentity(old.value.uow, { newId: () => "node-evidence", now: () => 10, createdBy: "seed" }).ok).toBe(true);
  expect(old.value.uow.run(tx => {
    tx.run("INSERT INTO owner_credential (id,kind,public_key,kdf_params,created_at,updated_at,created_by) VALUES ('owner-1','passphrase_scrypt',?,?,1,1,'seed')",
      ["11".repeat(32), JSON.stringify(KDF)]);
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p1','Проект',1,1,'seed')");
    tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c1','p1','Начатая заявка','active',1,1,'seed')");
    tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('t1','c1','p1','Старая карточка','work','runnable',1,1,'seed')");
    expect(saveVersion(tx, { ...definition, base_version: 0 }, by)).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "c1", pipeline_id: definition.id, branch: "imperium/c1" }, by);
    // Заявку начала прежняя версия: нынешний startRun требует таблиц новых схем.
    tx.run("UPDATE pipeline_run SET version=1,state='running',stage_key='dev-requirements',limits_json=?,started_at=100,deadline_at=?,seq=1,rev=rev+1 WHERE campaign_id='c1'",
      [JSON.stringify(definition.definition.limits), 100 + 12 * 3_600_000]);
    tx.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
      VALUES ('t1','c1','dev-requirements','work',1,100,100,'seed')`);
  }).ok).toBe(true);
  return sql.port;
}

it("после 24 → 28 открывает старую заявку и читает замечания только для выбранной карточки", async () => {
  const h = host();
  const db = seedAt24(h);
  expect(meta(h, "schema_version")).toBe("24");
  await start(h);
  expect(meta(h, "schema_version")).toBe("29");
  const call = vi.fn(h.callRpc);
  const port = pipelinePort({ call }, { submit: vi.fn() });
  const snapshot = await port.run("c1");
  expect(snapshot.run).toMatchObject({ title: "Начатая заявка", state: "running" });
  expect(snapshot.run).not.toHaveProperty("outsideReview");
  expect(snapshot.cards).toMatchObject([{ cardId: "t1", title: "Старая карточка" }]);
  const { host: surface } = mount(<Board data={snapshot} busy={false} send={vi.fn()} back={vi.fn()} reviewFindings={port.reviewFindings}/>);
  expect(call.mock.calls).toEqual([["view.run", { runId: "c1" }]]);
  const card = surface.querySelector<HTMLButtonElement>('[data-pipe-card="t1"] > button')!;
  await click(card);
  await until(() => expect(call).toHaveBeenLastCalledWith("view.run", { runId: "c1", findingsFor: "t1" }));
  expect(await call.mock.results.at(-1)!.value).toEqual({ ok: true, value: [] });
  expect(surface.querySelector('[aria-label="Замечания ревью"]')).toBeNull();
  await click(document.querySelector<HTMLButtonElement>('dialog button[data-part="cancel"]'));
  db.run("INSERT INTO review_finding(task_id,no,round,step,place,problem,need,state) VALUES ('t1',1,1,0,'api.ts:12','Неверный код','Вернуть 200','open')");
  await click(card);
  await until(() => expect(document.querySelector('[aria-label="Замечания ревью"]')?.textContent).toContain("Вернуть 200"));
  expect((await port.run("c1")).cards[0]).not.toHaveProperty("findings");
  expect(await h.callRpc("view.run", { runId: "c1", findingsFor: "missing" })).toEqual({ ok: false, code: "not_found" });
  db.run("UPDATE pipeline_run SET outside_count = 2, outside_omitted = 3 WHERE campaign_id = 'c1'");
  expect((await port.run("c1")).run.outsideReview).toEqual({ created: 2, omitted: 3 });
});
