// D867: идентификатор кластера, под которым проверяется подпись владельца; ожидания — литералы решения.
import { describe, expect, it } from "vitest";
import { proofClusterId, type MetaRecord } from "./meta.ts";

const record = (over: Partial<MetaRecord>): MetaRecord => ({
  instanceUuid: "inst-1", nodeId: "n1", clusterId: null, role: "standalone", persistGen: 1, keyState: "ok", restoredFrom: null, ...over,
});

describe("proofClusterId", () => {
  it("одиночный узел без cluster_id — идентификатор экземпляра", () => {
    expect(proofClusterId(record({}))).toBe("inst-1");
  });
  it.each(["standalone", "controller", "participant"] as const)("cluster_id есть (%s) — он", (role) => {
    expect(proofClusterId(record({ clusterId: "cl-7", role }))).toBe("cl-7");
  });
  it.each(["controller", "participant"] as const)("роль %s без cluster_id — идентификатора нет", (role) => {
    expect(proofClusterId(record({ role }))).toBeUndefined();
  });
});
