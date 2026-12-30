import { actionSubjects } from "../../src/core/application/permissions/vocab.ts";
import { expect, it } from "vitest";
import { effectiveRight, type PermissionSubject } from "../../src/core/application/permissions/effective.ts";

const supervisor: PermissionSubject = { kind: "automation", id: "commissar", assurance: "internal", invariantClass: "supervision" };
const open = { allow: "all" } as const;
const layers = { organization: open, project: open, role: open, task: open, platform: open };

it("T963: при открытых слоях комиссар может остановить попытку, но не обойти паузу", () => {
  expect(actionSubjects("pause.override")).toEqual([]);
  expect(effectiveRight(supervisor, "pause.override", {}, 10000, layers))
    .toEqual({ allowed: false, code: "unknown_action_for_subject" });
  expect(effectiveRight(supervisor, "request_stop", {}, 10000, layers).allowed).toBe(true);
});
