// P3B-06: топология Г2 (ADR-0011 §2.1 п.4). Ожидания — литералы из документа.
import { describe, expect, it } from "vitest";
import { checkTopology } from "./topology.ts";

const base = { imperiumServerId: "srv-imperium", agentServerId: "srv-agents", imperiumHosts: ["h-imperium"], agentHostId: "h-agent", requestedHostId: "h-agent" };

describe("checkTopology", () => {
  it("другой сервер, host агентов не в списке hosts → подтверждена", () => {
    expect(checkTopology(base)).toEqual({ confirmed: true, reason: null });
  });
  it("сервер агентов совпадает с сервером Империума → не подтверждена (П)", () => {
    expect(checkTopology({ ...base, agentServerId: "srv-imperium" })).toEqual({ confirmed: false, reason: "same_server" });
  });
  it("host агентов есть в списке hosts сервера Империума → не подтверждена", () => {
    expect(checkTopology({ ...base, imperiumHosts: ["h-imperium", "h-agent"] })).toEqual({ confirmed: false, reason: "agent_host_listed" });
  });
  it("host результата не совпадает с запрошенным → не подтверждена", () => {
    expect(checkTopology({ ...base, requestedHostId: "h-other" })).toEqual({ confirmed: false, reason: "host_mismatch" });
  });
  it.each([
    [{ imperiumServerId: null }], [{ agentServerId: null }], [{ agentHostId: "" }, ], [{ imperiumServerId: "" }], [{ agentServerId: "" }],
  ])("невозможно проверить (%j) → не подтверждена", (patch) => {
    expect(checkTopology({ ...base, ...patch })).toEqual({ confirmed: false, reason: "topology_unverifiable" });
  });
  it.each(["imperiumServerId", "agentServerId", "agentHostId", "requestedHostId", "imperiumHosts"])("T575-03: поле %s выпало (undefined) → не подтверждена, без исключения", (key) => {
    expect(checkTopology({ ...base, [key]: undefined } as never)).toEqual({ confirmed: false, reason: "topology_unverifiable" });
  });
  it("два отсутствующих идентификатора host не считаются равными", () => {
    expect(checkTopology({ ...base, agentHostId: undefined, requestedHostId: undefined } as never).confirmed).toBe(false);
  });
});
