// P6A-12, проверка (16) «снимок несёт права»: решения по действиям ревизии для снимка пуска — те же слои и та же проверка,
// что у команды. Ревизии проходят настоящие проверку и публикацию; ожидания — литералы таблицы слоя задачи.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLayersKit, readAuthority, seat } from "../../../tests/support/profile-kit.ts";
import type { Kit } from "../../../tests/support/ops-kit.ts";
import { AGENT_PROFILE_REVISION_TRIGGERS } from "../storage/migrations/0301-agent-profile-revision.ts";
import { createLaunchRights, type LaunchRightsInput } from "./launch-rights.ts";
import { actionOf } from "./ops/operation-actions.ts";
import { PROTECTED_OPERATIONS } from "./registry.ts";

let k: Kit;
beforeEach(() => {
  k = createLayersKit();
});
afterEach(() => k.close());

const rights = createLaunchRights({ readAuthority, attestedProviders: () => ["claude-code"] });
const ask = (over: Partial<LaunchRightsInput> = {}) => {
  const done = k.uow.run((tx) => rights(tx, { taskId: "t1", assignmentId: "as-dev", revisionId: "rev-dev", providerId: "claude-code", now: 10_000, ...over }));
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
};
const allowed = (action: string) => ({ action, allowed: true });
const denied = (action: string, reason: string) => ({ action, allowed: false, reason });
const ACTIONS = ["result.report", "task.update", "comment.add", "task.cancel", "review.verify"];

describe("права исполнителя для снимка пуска", () => {
  it("действия ревизии и только они: своё — разрешено, чужое слою задачи — снято с причиной и слоем", () => {
    seat(k, "dev", { task: "t1", actions: ACTIONS });
    expect(ask()).toEqual([
      allowed("result.report"), allowed("task.update"), allowed("comment.add"),
      // Приёмка отклоняется раньше слоёв: постоянного идентификатора у будущего субъекта ещё нет.
      denied("task.cancel", "not_granted:task"), denied("review.verify", "identity_not_permanent"),
    ]);
  });

  it.each([["провайдер не в перечне", "claude-code", []], ["провайдер, которому attested недоступен", "acp-codex-acp", ["acp-codex-acp"]]] as const)(
    "%s — уровень claimed: остаётся закрытый набор", (_name, providerId, listed) => {
      seat(k, "dev", { task: "t1", actions: ["result.report", "task.update"] });
      const claimed = createLaunchRights({ readAuthority, attestedProviders: () => listed });
      const done = k.uow.run((tx) => claimed(tx, { taskId: "t1", assignmentId: "as-dev", revisionId: "rev-dev", providerId, now: 10_000 }));
      expect(done).toMatchObject({ ok: true, value: [allowed("result.report"), denied("task.update", "claimed_closed_set")] });
    });

  it("действия, по которым поручение обещает инструменты, — те, что требуют сами операции", () => {
    expect([actionOf("result.report"), actionOf("task.transition")]).toEqual(["result.report", "task.update"]);
    // Переход на проверку требует второго права сверх действия операции (D972).
    expect(PROTECTED_OPERATIONS["task.transition"]!.requires?.("review")).toEqual(["review.request"]);
  });

  it("ревизия без прав — пустой перечень, а не отказ", () => {
    seat(k, "dev", { task: "t1", actions: [] });
    expect(ask()).toEqual([]);
  });

  const corrupt = (sql: string) => {
    for (const trigger of AGENT_PROFILE_REVISION_TRIGGERS) k.st.port.run(`DROP TRIGGER ${trigger}`);
    k.st.port.run(sql);
  };
  it.each<[string, () => void, Partial<LaunchRightsInput>]>([
    ["архивная ревизия", () => k.st.port.run("UPDATE agent_profile_revision SET state = 'archived', updated_at = 2"), {}],
    ["тело не сходится с хэшем", () => corrupt("UPDATE agent_profile_revision SET body_json = replace(body_json, 'task.update', 'task.cancel')"), {}],
    ["тело не разбирается", () => corrupt("UPDATE agent_profile_revision SET body_json = '{'"), {}],
    ["ревизии нет", () => undefined, { revisionId: "rev-none" }],
    ["назначение другой задачи", () => undefined, { taskId: "t2" }],
  ])("%s → перечня нет, а не пустой перечень", (_name, spoil, over) => {
    seat(k, "dev", { task: "t1", actions: ["task.update"] });
    spoil();
    expect(ask(over)).toBeUndefined();
  });
});
