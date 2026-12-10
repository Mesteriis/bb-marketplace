import { expect, it } from "vitest";
import { briefSchema } from "../src/core/brief";
import { sample } from "./fixture";

const team = {
  worker: { providerId: "local", model: "small" },
  reviewer: { providerId: "remote", model: "medium" },
};
const stages = [
  { name: "Parser", adrs: [] },
  { name: "View", adrs: [] },
  { name: "Integration", adrs: [], dependsOn: [1, 2] },
];

it("preserves role selections and explicit dependencies in the versioned brief", () => {
  const brief = { ...sample, stages, team };
  expect(briefSchema.parse(brief)).toEqual(brief);
  expect(briefSchema.parse(sample)).toEqual(sample);
});

it.each([[0], [1, 1], [3], [4], [-1], [1.5]])(
  "rejects an invalid dependency list (%j)",
  (...ids) => {
    const edited = [...stages.slice(0, 2), { ...stages[2], dependsOn: ids }];
    expect(
      briefSchema.safeParse({ ...sample, team, stages: edited }).success,
    ).toBe(false);
  },
);

it("requires both model selections for team execution", () => {
  expect(briefSchema.safeParse({ ...sample, team }).success).toBe(false);
  const incomplete = { ...team, worker: { ...team.worker, model: " " } };
  expect(
    briefSchema.safeParse({ ...sample, stages, team: incomplete }).success,
  ).toBe(false);
});
