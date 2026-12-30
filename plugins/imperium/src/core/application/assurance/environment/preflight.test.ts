// P3B-06: preflight на двойнике порта пробы и строка host_environment (data-schema §7a).
import { describe, expect, it } from "vitest";
import { effectiveEnvironment } from "./mode.ts";
import { hostEnvironmentRow, runPreflight } from "./preflight.ts";
import type { CredentialProbeResult, FileProbeResult, HostProbePort, PlatformFacts, PortTopology } from "./probe-port.ts";

class FakeProbe implements HostProbePort {
  readonly calls: string[] = [];
  constructor(
    private readonly files: FileProbeResult,
    private readonly creds: CredentialProbeResult,
    private readonly topo: PortTopology,
    private readonly enforced = false,
    private readonly plat: PlatformFacts = { controller: "linux", agent: "linux" },
    private readonly boom: ReadonlySet<string> = new Set(),
  ) {}
  private hit(name: string, h: string) { this.calls.push(`${name}:${h}`); if (this.boom.has(name)) throw new Error(`${name} failed`); }
  topology(h: string) { this.hit("topology", h); return this.topo; }
  probeFiles(h: string) { this.hit("files", h); return this.files; }
  probeCredentials(h: string) { this.hit("creds", h); return this.creds; }
  probeEnforced(h: string) { this.hit("enforced", h); return this.enforced; }
  platform(h: string) { this.hit("platform", h); return this.plat; }
}
const denied: FileProbeResult = {
  method: "process",
  entries: [{ target: "data_dir", outcome: "EACCES" }, { target: "code_dir", outcome: "EPERM" }, { target: "bb_dir", outcome: "EACCES" }, { target: "secrets", outcome: "EACCES" }],
};
const credsOk: CredentialProbeResult = { state: "done", credentials: "denied", controllerApi: "denied" };
const topo: PortTopology = { imperiumServerId: "srv-i", agentServerId: "srv-a", imperiumHosts: ["h-i"], agentHostId: "h-a" };

describe("runPreflight", () => {
  it("опрашивает порт для указанного host и вычисляет Г с отпечатком среды", () => {
    const port = new FakeProbe(denied, credsOk, topo, true);
    const r = runPreflight(port, "h-a");
    expect(port.calls).toEqual(["topology:h-a", "files:h-a", "creds:h-a", "enforced:h-a", "platform:h-a"]);
    expect(r).toMatchObject({ env_mode: "G", isolation: "enforced", hostId: "h-a" });
  });
  it("host без каталога плагина → недоступно, не Г", () => {
    const enoent: FileProbeResult = { method: "process", entries: ["data_dir", "code_dir", "bb_dir", "secrets"].map((t) => ({ target: t as "data_dir", outcome: "ENOENT" as const })) };
    const r = runPreflight(new FakeProbe(enoent, credsOk, topo), "h-a");
    expect(r).toMatchObject({ env_mode: "P", unavailable_on_host: true });
  });
  it("без идентификатора сервера режим П", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, { ...topo, imperiumServerId: null }), "h-a");
    expect(r).toMatchObject({ env_mode: "P", hostId: "h-a" });
  });
  it("запись хранит снимок фактов, на которых вычислена", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, topo), "h-a");
    expect(r.facts).toEqual({ files: { method: "process", entries: [{ target: "bb_dir", outcome: "EACCES" }, { target: "code_dir", outcome: "EPERM" }, { target: "data_dir", outcome: "EACCES" }, { target: "secrets", outcome: "EACCES" }] }, credentials: credsOk, topology: { ...topo, requestedHostId: "h-a" }, platform: { controller: "linux", agent: "linux" }, enforcedConfirmed: false, failed: [] });
  });
  it("host в ответе топологии другой → П", () => {
    expect(runPreflight(new FakeProbe(denied, credsOk, { ...topo, agentHostId: "h-b" }), "h-a")).toMatchObject({ env_mode: "P", topology_checked: false });
  });
  it.each(["topology", "files", "creds", "platform"])("T536-01/R06: исключение пробы %s → запись П с причиной, не исключение", (name) => {
    const r = runPreflight(new FakeProbe(denied, credsOk, topo, true, undefined, new Set([name])), "h-a");
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain(`probe_failed:${name}`);
  });
  it("D109: исключение пробы enforced → П/gateway_only с probe_failed:enforced (не подмена false)", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, topo, true, undefined, new Set(["enforced"])), "h-a");
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
    expect(r.reasons).toEqual(["probe_failed:enforced"]);
    expect(r.facts.failed).toEqual(["enforced"]);
  });
  it("D109: явное false — не сбой: Г/gateway_only, failed пуст", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, topo, false), "h-a");
    expect(r).toMatchObject({ env_mode: "G", isolation: "gateway_only", reasons: [] });
    expect(r.facts.failed).toEqual([]);
  });
  it.each([[undefined], [null], [{}]])("D109: пустой ответ файловой пробы (%j) → П с probe_failed:files", (bad) => {
    const r = runPreflight(new FakeProbe(bad as never, credsOk, topo, true), "h-a");
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
    expect(r.reasons).toContain("probe_failed:files");
  });
  it("D109: пустой список записей файловой пробы → П, без исключения", () => {
    expect(runPreflight(new FakeProbe({ method: "process", entries: [] }, credsOk, topo), "h-a")).toMatchObject({ env_mode: "P" });
  });
  it("D109: hosts с пустым идентификатором и разреженный массив → запись П с probe_failed:topology", () => {
    // eslint-disable-next-line no-sparse-arrays
    for (const hosts of [["h-i", ""], ["h-i", , "h-j"]] as unknown as string[][]) {
      const r = runPreflight(new FakeProbe(denied, credsOk, { ...topo, imperiumHosts: hosts }, true), "h-a");
      expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
      expect(r.reasons).toContain("probe_failed:topology");
    }
  });
  it("исключение пробы учётных данных → g2_unverified", () => {
    expect(runPreflight(new FakeProbe(denied, credsOk, topo, false, undefined, new Set(["creds"])), "h-a").reasons).toContain("g2_unverified");
  });
  it("macOS → П при полном наборе отказов", () => {
    expect(runPreflight(new FakeProbe(denied, credsOk, topo, true, { controller: "darwin", agent: "linux" }), "h-a")).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
  });
});

describe("hostEnvironmentRow", () => {
  it("строка по колонкам data-schema §7a; булево — 0/1, причины — в method не попадают", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, topo), "h-a");
    expect(hostEnvironmentRow({ node_id: "node-1", provider: "claude-code", result: r, at: 1000 })).toEqual({
      node_id: "node-1", host_id: "h-a", provider: "claude-code", env_mode: "G", isolation: "gateway_only", topology_checked: 1, method: "process", evidence_level: "probe", at: 1000,
    });
  });
  it("проба тредом: method=thread, evidence_level=model_report, topology_checked=1 при подтверждённой топологии, режим П", () => {
    const r = runPreflight(new FakeProbe({ method: "thread", writable: false }, credsOk, topo), "h-a");
    expect(hostEnvironmentRow({ node_id: "n", provider: null, result: r, at: 5 })).toEqual({
      node_id: "n", host_id: "h-a", provider: null, env_mode: "P", isolation: "gateway_only", topology_checked: 1, method: "thread", evidence_level: "model_report", at: 5,
    });
  });
  it("T536-06: топология не подтверждена → topology_checked=0", () => {
    const r = runPreflight(new FakeProbe(denied, credsOk, { ...topo, agentServerId: "srv-i" }), "h-a");
    expect(hostEnvironmentRow({ node_id: "n", provider: null, result: r, at: 1 })).toMatchObject({ env_mode: "P", topology_checked: 0 });
  });
});

describe("T575-01: снимок фактов не зависит от объектов порта", () => {
  const mk = () => {
    const entries: { target: "data_dir" | "code_dir" | "bb_dir" | "secrets"; outcome: "ok" | "EACCES" | "EPERM" | "ENOENT" | "error" }[] = [
      { target: "data_dir", outcome: "EACCES" }, { target: "code_dir", outcome: "EPERM" }, { target: "bb_dir", outcome: "EACCES" }, { target: "secrets", outcome: "EACCES" },
    ];
    const hosts = ["h-i"];
    const files: FileProbeResult = { method: "process", entries };
    const topology: PortTopology = { ...topo, imperiumHosts: hosts };
    return { entries, hosts, files, topology };
  };
  const currentOf = (files: FileProbeResult, topology: PortTopology) => ({
    files, credentials: credsOk, topology: { ...topology, requestedHostId: "h-a" }, platform: { controller: "linux", agent: "linux" }, enforcedConfirmed: false, failed: [],
  } as const);
  it("порт изменяет массив записей на месте после preflight → свежие факты дают П, changed=true", () => {
    const m = mk();
    const record = runPreflight(new FakeProbe(m.files, credsOk, m.topology), "h-a");
    expect(record.env_mode).toBe("G");
    expect(effectiveEnvironment({ record, current: currentOf(m.files, m.topology) })).toEqual({ env_mode: "G", isolation: "gateway_only", source: "fresh", changed: false });
    m.entries[1] = { target: "code_dir", outcome: "ok" };
    expect(effectiveEnvironment({ record, current: currentOf(m.files, m.topology) })).toEqual({ env_mode: "P", isolation: "gateway_only", source: "fresh", changed: true });
  });
  it("порт изменяет на месте список hosts → П, changed=true", () => {
    const m = mk();
    const record = runPreflight(new FakeProbe(m.files, credsOk, m.topology), "h-a");
    m.hosts.push("h-a");
    expect(effectiveEnvironment({ record, current: currentOf(m.files, m.topology) })).toMatchObject({ env_mode: "P", changed: true });
  });
  it("сохранённый снимок заморожен и не меняется при изменении массивов порта", () => {
    const m = mk();
    const record = runPreflight(new FakeProbe(m.files, credsOk, m.topology), "h-a");
    m.entries[1] = { target: "code_dir", outcome: "ok" };
    m.hosts.push("x");
    expect(record.facts.topology.imperiumHosts).toEqual(["h-i"]);
    expect(Object.isFrozen(record.facts)).toBe(true);
    expect(Object.isFrozen(record.facts.topology.imperiumHosts)).toBe(true);
  });
  it("порт вернул неполный ответ (нет imperiumHosts, id=undefined) → запись П с probe_failed:topology, без исключения", () => {
    const bad = { ...topo, imperiumHosts: undefined } as unknown as PortTopology;
    const r = runPreflight(new FakeProbe(denied, credsOk, bad), "h-a");
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain("probe_failed:topology");
    const bad2 = { ...topo, agentServerId: undefined } as unknown as PortTopology;
    expect(runPreflight(new FakeProbe(denied, credsOk, bad2), "h-a").reasons).toContain("probe_failed:topology");
  });
  it("порт вернул credentials без state=done → probe_failed:creds и g2_unverified", () => {
    const bad = { credentials: "denied", controllerApi: "denied" } as unknown as CredentialProbeResult;
    const r = runPreflight(new FakeProbe(denied, bad, topo), "h-a");
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain("probe_failed:creds");
    expect(r.reasons).toContain("g2_unverified");
  });
});
