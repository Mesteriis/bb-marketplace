import { expect, it } from "vitest";
import { attemptRoleObservation, resourceReports } from "./role-observation.ts";

it("принимает сорок рекомендаций и сорок отметок в старом формате записи", () => {
  const recommendations = [
    ...Array.from({ length: 32 }, (_, i) => ({ kind: "skill", index: i + 1, name: "skill-" + i })),
    ...Array.from({ length: 8 }, (_, i) => ({ kind: "server", index: i + 33, pluginId: "p", serverId: "server-" + i })),
  ];
  const reported = recommendations.map(({ index }) => ({ index, status: "used" }));
  const old = { delivery: "sent", recommendations, requested: { providerId: "claude-code", model: "sonnet" },
    observed: null, catalog: null, reported, reportedAt: 1 };
  expect(attemptRoleObservation.parse(old).recommendations.at(-1)).toEqual({ kind: "server", index: 40, pluginId: "p", serverId: "server-7" });
  expect(resourceReports.parse(reported)).toHaveLength(40);
  expect(resourceReports.safeParse([...reported, { index: 40, status: "used" }]).success).toBe(false);
  expect(resourceReports.safeParse([{ index: 41, status: "used" }]).success).toBe(false);
});
