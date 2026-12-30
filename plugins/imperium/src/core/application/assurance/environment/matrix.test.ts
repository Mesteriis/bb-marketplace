// D109: матрица «уровень = минимум, доказанный текущими фактами». Ожидание задано независимым оракулом из ADR-0011 §2.1
// (не вызовом проверяемого кода); прежняя запись (любая) на результат влиять не должна.
import { describe, expect, it } from "vitest";
import { effectiveEnvironment } from "./mode.ts";
import { runPreflight } from "./preflight.ts";
import type { CredentialProbeResult, FileProbeResult, HostProbePort, PlatformFacts, PortTopology } from "./probe-port.ts";

const T = ["data_dir", "code_dir", "bb_dir", "secrets"] as const;
const proc = (o: (t: (typeof T)[number]) => "ok" | "EACCES" | "EPERM" | "ENOENT"): FileProbeResult => ({ method: "process", entries: T.map((target) => ({ target, outcome: o(target) })) });
const FILES: readonly [string, FileProbeResult, boolean][] = [
  ["denied", proc((t) => (t === "code_dir" ? "EPERM" : "EACCES")), true],
  ["code-ok", proc((t) => (t === "code_dir" ? "ok" : "EACCES")), false],
  ["enoent", proc(() => "ENOENT"), false],
  ["thread", { method: "thread", writable: false }, false],
  ["unavailable", { method: "unavailable" }, false],
];
const CREDS: readonly [string, CredentialProbeResult, boolean][] = [
  ["denied", { state: "done", credentials: "denied", controllerApi: "denied" }, true],
  ["readable", { state: "done", credentials: "readable", controllerApi: "denied" }, false],
  ["reachable", { state: "done", credentials: "denied", controllerApi: "reachable" }, false],
  ["unavailable", { state: "unavailable" }, false],
];
const TOPO: readonly [string, PortTopology, boolean][] = [
  ["ok", { imperiumServerId: "s-i", agentServerId: "s-a", imperiumHosts: ["h-i"], agentHostId: "h" }, true],
  ["same", { imperiumServerId: "s-i", agentServerId: "s-i", imperiumHosts: ["h-i"], agentHostId: "h" }, false],
  ["listed", { imperiumServerId: "s-i", agentServerId: "s-a", imperiumHosts: ["h-i", "h"], agentHostId: "h" }, false],
  ["unknown", { imperiumServerId: null, agentServerId: "s-a", imperiumHosts: ["h-i"], agentHostId: "h" }, false],
];
const PLAT: readonly [string, PlatformFacts, boolean][] = [
  ["linux", { controller: "linux", agent: "linux" }, true],
  ["mac-agent", { controller: "linux", agent: "darwin" }, false],
  ["mac-controller", { controller: "darwin", agent: "linux" }, false],
];
const FAIL = [null, "files", "creds", "topology", "enforced", "platform"] as const;

class Port implements HostProbePort {
  constructor(private readonly f: FileProbeResult, private readonly c: CredentialProbeResult, private readonly t: PortTopology, private readonly p: PlatformFacts, private readonly e: boolean, private readonly boom: string | null) {}
  private hit(n: string) { if (this.boom === n) throw new Error(n); }
  topology() { this.hit("topology"); return this.t; }
  probeFiles() { this.hit("files"); return this.f; }
  probeCredentials() { this.hit("creds"); return this.c; }
  probeEnforced() { this.hit("enforced"); return this.e; }
  platform() { this.hit("platform"); return this.p; }
}

describe("матрица D109", () => {
  it("каждая комбинация: уровень = минимум по текущим фактам; прежняя запись не влияет", () => {
    let combos = 0;
    const bad: string[] = [];
    const priors = [runPreflight(new Port(FILES[0]![1], CREDS[0]![1], TOPO[0]![1], PLAT[0]![1], true, null), "h"), runPreflight(new Port(FILES[1]![1], CREDS[1]![1], TOPO[1]![1], PLAT[1]![1], false, null), "h"), null];
    for (const [fn, f, fok] of FILES) for (const [cn, c, cok] of CREDS) for (const [tn, t, tok] of TOPO) for (const [pn, p, pok] of PLAT)
      for (const e of [true, false]) for (const boom of FAIL) for (const prior of priors) {
        combos += 1;
        const rec = runPreflight(new Port(f, c, t, p, e, boom), "h");
        const eff = effectiveEnvironment({ declared: "G", record: prior, current: rec.facts });
        const ok = boom === null && pok;
        const wantMode = ok && fok && cok && tok ? "G" : "P";
        const wantIso = ok && e ? "enforced" : "gateway_only";
        const id = `${fn}/${cn}/${tn}/${pn}/enf=${e}/fail=${boom}`;
        if (rec.env_mode !== wantMode || rec.isolation !== wantIso || eff.env_mode !== wantMode || eff.isolation !== wantIso) bad.push(id);
      }
    console.log(`matrix: combos=${combos} mismatches=${bad.length}`);
    expect(bad).toEqual([]);
    expect(combos).toBe(8640);
  });
});
