import { describe, expect, it } from "vitest";
import { ThreadEnvironmentSchema, type ThreadEnvironment } from "./index.ts";

// ADR-0004 §2а.2, литерал перенесён вручную (проверка 8а): project-default | reuse | host{hostId, workspace}.
const ACCEPTED: readonly ThreadEnvironment[] = [
  { type: "project-default" },
  { type: "reuse", environmentId: "env_1" },
  { type: "host", hostId: "host_1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
  { type: "host", hostId: "host_1", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "feature/x" } } },
  { type: "host", hostId: "host_1", workspace: { type: "unmanaged", path: null } },
  { type: "host", hostId: "host_1", workspace: { type: "unmanaged", path: "/work", branch: { kind: "existing", name: "main" } } },
  { type: "host", hostId: "host_1", workspace: { type: "unmanaged", path: "/work", branch: { kind: "new", baseBranch: "main" } } },
  { type: "host", hostId: "host_1", workspace: { type: "personal" } },
];

// Эти значения типом не допускаются (иначе директива `@ts-expect-error` сама станет ошибкой компиляции).
// @ts-expect-error в SDK 0.6.255 варианта worktree нет
const worktree: ThreadEnvironment = { type: "worktree", baseBranch: "main" };
// @ts-expect-error вариант provider в v1 не поддерживается
const provider: ThreadEnvironment = { type: "provider", environmentProviderId: "p", inputs: null };
// @ts-expect-error hostId в порте обязателен
const hostWithoutId: ThreadEnvironment = { type: "host", workspace: { type: "personal" } };
// @ts-expect-error у reuse нужен environmentId
const reuseWithoutId: ThreadEnvironment = { type: "reuse" };

describe("ThreadEnvironment: every variant is closed and non-empty (F-38 M5, M11)", () => {
  const host = { type: "host", hostId: "h", workspace: { type: "personal" } };
  it("an extra key is refused on every variant and workspace", () => {
    expect(ThreadEnvironmentSchema.safeParse({ ...host, extra: 1 }).success).toBe(false);
    expect(ThreadEnvironmentSchema.safeParse({ type: "reuse", environmentId: "e", extra: 1 }).success).toBe(false);
    expect(ThreadEnvironmentSchema.safeParse({ ...host, workspace: { type: "personal", extra: 1 } }).success).toBe(false);
    expect(ThreadEnvironmentSchema.safeParse({ ...host, workspace: { type: "unmanaged", path: null, extra: 1 } }).success).toBe(false);
    expect(ThreadEnvironmentSchema.safeParse({ ...host, workspace: { type: "managed-worktree", baseBranch: { kind: "default" }, extra: 1 } }).success).toBe(false);
  });
  it("an empty or blank environmentId of reuse is refused, a normal one is kept as is (QA-T091-02)", () => {
    for (const blank of ["", " ", "   ", "\t", "\n", " \t\n "]) {
      expect(ThreadEnvironmentSchema.safeParse({ type: "reuse", environmentId: blank }).success, JSON.stringify(blank)).toBe(false);
    }
    expect(ThreadEnvironmentSchema.parse({ type: "reuse", environmentId: " env 1 " })).toEqual({ type: "reuse", environmentId: " env 1 " });
  });
  it("the personal workspace is strict (QA-T091-02, M24)", () => {
    expect(ThreadEnvironmentSchema.safeParse({ ...host, workspace: { type: "personal", path: "/x" } }).success).toBe(false);
  });
  it("an empty hostId is refused", () => {
    expect(ThreadEnvironmentSchema.safeParse({ type: "reuse", environmentId: "" }).success).toBe(false);
    expect(ThreadEnvironmentSchema.safeParse({ ...host, hostId: "" }).success).toBe(false);
  });
});

describe("ThreadEnvironment: type and schema equal the literal of ADR-0004 §2а.2 (check 8а)", () => {
  it.each(ACCEPTED.map((e) => [JSON.stringify(e), e] as const))("accepts %s unchanged", (_name, env) => {
    expect(ThreadEnvironmentSchema.parse(env)).toEqual(env);
  });

  it.each([
    ["worktree", worktree],
    ["provider", provider],
    ["host without hostId", hostWithoutId],
    ["reuse without environmentId", reuseWithoutId],
    ["empty object", {}],
    ["unknown workspace", { type: "host", hostId: "h", workspace: { type: "remote" } }],
    ["named baseBranch without name", { type: "host", hostId: "h", workspace: { type: "managed-worktree", baseBranch: { kind: "named" } } }],
    ["extra key", { type: "project-default", hostId: "h" }],
  ])("refuses %s", (_name, value) => {
    expect(ThreadEnvironmentSchema.safeParse(value).success).toBe(false);
  });
});
