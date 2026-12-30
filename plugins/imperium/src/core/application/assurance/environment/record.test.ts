// P3C-10: строка `host_environment` и событие `environment.preflight` одной единицей работы, на настоящей транзакции.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../../storage/migrations/index.ts";
import { createUnitOfWork } from "../../../storage/unit-of-work.ts";
import type { PreflightRecord } from "./mode.ts";
import { runPreflight } from "./preflight.ts";
import type { HostProbePort } from "./probe-port.ts";
import { recordHostPreflight, recordHostsUnavailable, type CollectedReport, type CollectFailure, type PreflightWriter } from "./record.ts";

type Raw = Record<string, unknown>;
const UNVERIFIED = ["write_probe_not_performed", "bb_code_dir_unverified", "os_user_unverified", "nested_paths_unverified"];
const REASONS = ["probe_unavailable", "g2_unverified", "same_server", "platform_not_linux"];
const MARKER = "SECRET-MARKER-91";

let st: TestStorage;
let writer: PreflightWriter;
let now: number;
let seq: number;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  now = 100;
  seq = 0;
  writer = { uow: createUnitOfWork(st.port, () => null), nodeId: "n1", bootId: "b1", clock: { now: () => now }, newId: () => `ev-${++seq}` };
});
afterEach(() => st.close());

const pre = (over: Partial<PreflightRecord> = {}): PreflightRecord => ({
  hostId: "h1", env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable",
  unavailable_on_host: false, reasons: REASONS, facts: {} as never, factsKey: "", ...over,
});
const report = (over: Partial<CollectedReport> = {}): CollectedReport => ({ unverified: UNVERIFIED, permissions: [], unanswered: [], ...over });
const write = (preflight = pre(), collected: CollectedReport | CollectFailure = report(), hostProbe: "disabled" | null = "disabled") =>
  recordHostPreflight(writer, { preflight, collected, hostProbe: hostProbe ?? undefined });

const rows = () => st.port.all<Raw>("SELECT * FROM host_environment ORDER BY host_id");
const events = () =>
  st.port
    .all<Raw & { actor_json: string; entity_refs_json: string; payload_json: string; result: string }>("SELECT action, result, actor_json, origin_node_id, correlation_id, confidence, entity_refs_json, payload_json, source_ts FROM event ORDER BY seq")
    .map(({ actor_json, entity_refs_json, payload_json, ...rest }) => ({
      ...rest,
      result: rest.result,
      actor: JSON.parse(actor_json as string) as unknown,
      refs: JSON.parse(entity_refs_json as string) as unknown,
      payload: JSON.parse(payload_json as string) as Raw,
    }));
const payload = (at = 0) => events()[at]!.payload;

describe("запись строки и события", () => {
  it("успех: строка П и одно событие с двенадцатью ключами", () => {
    expect(write()).toMatchObject({ ok: true });
    expect(rows()).toEqual([
      {
        node_id: "n1", host_id: "h1", provider: null, env_mode: "P", isolation: "gateway_only", topology_checked: 0, method: "unavailable",
        evidence_level: "none", at: 100, created_at: 100, updated_at: 100, created_by: "environment-preflight",
      },
    ]);
    expect(events()).toEqual([
      {
        action: "environment.preflight", result: "ok", origin_node_id: "n1", correlation_id: "b1", confidence: "observed", source_ts: 100,
        actor: { kind: "system", id: "environment-preflight" },
        refs: [{ type: "host_environment", id: "n1:h1", rev: 0 }],
        payload: {
          node_id: "n1", host_id: "h1", env_mode: "P", isolation: "gateway_only", topology_checked: false, method: "unavailable",
          evidence_level: "none", host_probe: "disabled", reasons: REASONS, unverified: UNVERIFIED, permissions: [], unanswered: [],
        },
      },
    ]);
  });

  it("(4) повтор того же host: строка одна и заменена, событий два, created_at — от первой записи", () => {
    write();
    now = 200;
    write(pre({ topology_checked: true }));
    expect(rows()).toMatchObject([{ host_id: "h1", at: 200, created_at: 100, updated_at: 200, topology_checked: 1 }]);
    expect(events()).toHaveLength(2);
  });

  const breakEvents = () => st.port.run("CREATE TRIGGER no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'no'); END");

  it("(5) сбой записи события на первом запуске: строки нет", () => {
    breakEvents();
    expect(write()).toMatchObject({ ok: false });
    expect(rows()).toEqual([]);
  });

  it.each(["collect_failed", "collect_timeout"] as const)("(5) сбой записи события при %s тоже отменяет строку", (failure) => {
    breakEvents();
    expect(write(pre(), failure)).toMatchObject({ ok: false });
    expect(rows()).toEqual([]);
  });

  it("(5) на повторном запуске остаются прежняя строка и прежнее событие", () => {
    write();
    const before = [rows(), events()];
    breakEvents();
    now = 200;
    expect(write(pre({ topology_checked: true }))).toMatchObject({ ok: false });
    expect([rows(), events()]).toEqual(before);
  });

  it.each(["collect_failed", "collect_timeout"] as const)("%s: код в result и причинах, списки пусты", (failure) => {
    write(pre({ reasons: ["probe_unavailable", "platform_not_linux"] }), failure);
    expect(events()[0]!.result).toBe(failure);
    expect(payload()).toMatchObject({
      reasons: ["probe_unavailable", "platform_not_linux", failure, "g2_unverified"], unverified: [], permissions: [], unanswered: [],
    });
  });

  it("пустой список непроверенного от адаптера не дополняется", () => {
    write(pre(), report({ unverified: [] }));
    expect(payload().unverified).toEqual([]);
  });
});

describe("(10) режим ставит запись, а не ядро", () => {
  const proven: HostProbePort = {
    topology: () => ({ imperiumServerId: "srv-i", agentServerId: "srv-a", imperiumHosts: ["h-i"], agentHostId: "h1" }),
    probeFiles: () => ({
      method: "process",
      entries: (["data_dir", "code_dir", "bb_dir", "secrets"] as const).map((target) => ({ target, outcome: "EACCES" as const })),
    }),
    probeCredentials: () => ({ state: "done", credentials: "denied", controllerApi: "denied" }),
    probeEnforced: () => true,
    platform: () => ({ controller: "linux", agent: "linux" }),
  };

  it("«всё доказано»: ядро даёт Г и enforced, запись — П и gateway_only", () => {
    const preflight = runPreflight(proven, "h1");
    expect([preflight.env_mode, preflight.isolation]).toEqual(["G", "enforced"]);
    write(preflight);
    expect(rows()).toMatchObject([{ env_mode: "P", isolation: "gateway_only", topology_checked: 1, method: "process", evidence_level: "probe" }]);
    expect(payload()).toMatchObject({ env_mode: "P", isolation: "gateway_only", reasons: ["g2_unverified", "closed_variant"] });
  });

  it.each([
    ["только env_mode G", { env_mode: "G" }],
    ["только isolation enforced", { isolation: "enforced" }],
  ] as const)("%s → closed_variant после g2_unverified", (_name, over) => {
    write(pre({ ...over, reasons: ["same_server"] }));
    expect(rows()).toMatchObject([{ env_mode: "P", isolation: "gateway_only" }]);
    expect(payload().reasons).toEqual(["same_server", "g2_unverified", "closed_variant"]);
  });
});

describe("(12) в событие не попадает лишнее", () => {
  const dirty = (target: string, permission: string) => ({
    target, permission, mode: MARKER, uid: MARKER, gid: MARKER, outcome: MARKER, path: MARKER, extra: MARKER,
  });

  it("из прав — только пары перечислений, из молчавших вызовов — только коды", () => {
    write(
      pre({ method: "process", reasons: ["files_unconfirmed", `плохая ${MARKER}`, "bad reason", "Upper", "a:b:c", "probe_failed:files"] }),
      {
        ...report({
          permissions: [dirty("data_dir", "denied"), dirty("code_dir", "allowed"), dirty("bb_dir", "missing"), dirty(MARKER, "denied"), dirty("data_dir", MARKER)],
          unanswered: [{ call: "host.probeEnvironment", reason: MARKER }, { call: MARKER }] as never,
        }),
        extra: MARKER,
      } as never,
      null,
    );
    expect(payload()).toMatchObject({
      permissions: [
        { target: "data_dir", permission: "denied" },
        { target: "code_dir", permission: "allowed" },
        { target: "bb_dir", permission: "missing" },
      ],
      unanswered: ["host.probeEnvironment"],
      host_probe: "no_answer",
      reasons: ["files_unconfirmed", "probe_failed:files", "g2_unverified"],
    });
    expect(Object.keys(payload())).toHaveLength(12);
    expect(JSON.stringify(st.port.all("SELECT * FROM event"))).not.toContain(MARKER);
  });

  it.each([
    ["параметр подан", "disabled", "process", ["host.probeEnvironment"], "disabled"],
    ["вызов молчал", null, "process", ["host.probeEnvironment"], "no_answer"],
    ["процесс-проба была", null, "process", ["plugins.list"], "answered"],
    ["клиента нет или отказ", null, "unavailable", [], "unavailable"],
    ["пробный тред", null, "thread", [], "unavailable"],
  ] as const)("host_probe: %s", (_name, hostProbe, method, calls, expected) => {
    write(pre({ method }), report({ unanswered: calls.map((call) => ({ call })) }), hostProbe);
    expect(payload().host_probe).toBe(expected);
  });
});

describe("событие уровня узла", () => {
  it.each(["hosts_list_failed", "hosts_list_timeout", "hosts_list_empty"] as const)("%s: строк 0, одно событие без host", (reason) => {
    expect(recordHostsUnavailable(writer, { reason, hostProbe: "disabled" })).toMatchObject({ ok: true });
    expect(rows()).toEqual([]);
    expect(events()).toMatchObject([
      {
        action: "environment.preflight", result: "hosts_unavailable", correlation_id: "b1",
        refs: [{ type: "node", id: "n1", rev: 0 }],
        payload: {
          node_id: "n1", host_id: null, env_mode: "P", isolation: "gateway_only", topology_checked: false, method: "unavailable",
          evidence_level: "none", host_probe: "disabled", reasons: [reason], unverified: [], permissions: [], unanswered: [],
        },
      },
    ]);
  });
});
