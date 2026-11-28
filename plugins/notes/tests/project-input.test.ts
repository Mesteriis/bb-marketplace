import { expect, it } from "vitest";
import { projectInput } from "../src/adapters/bb/project-input";

it("omits the project field entirely for personal notes and the global list", () => {
  expect(projectInput(undefined)).toStrictEqual({});
});
it("passes the selected project to BB", () => {
  expect(projectInput("alpha")).toStrictEqual({ projectId: "alpha" });
});
