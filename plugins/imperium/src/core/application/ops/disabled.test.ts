// D122, T697. Новые команды проходят через execute, включая проверку прав и хранение исхода.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";

import type { CommandActor } from "../envelope.ts";
import * as operations from "./task.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t", { phase: "review" });
});
afterEach(() => k.close());

const counts = () => k.row("SELECT (SELECT COUNT(*) FROM command_log) AS commands, (SELECT COUNT(*) FROM event) AS events, (SELECT COUNT(*) FROM outbox) AS intents");
const task = () => k.row("SELECT phase, rev, block_reason FROM task WHERE id='t'");
const scope = { task: "t" };
const command_id = "01930000-0000-7000-9000-000000000099";
/** Субъект, которого выдаёт транспорт этого канала: иных сочетаний «вид — канал» не бывает. */
const BY_CHANNEL: Record<"ui" | "cli" | "tool" | "scheduler" | "federation", CommandActor> = {
  ui: OWNER, cli: ANON, tool: agent("qa"),
  scheduler: { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" },
  federation: { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" },
};

describe("T697 — граница отключённых операций", () => {
  it.each(["ui", "cli", "tool", "scheduler", "federation"] as const)("обе паузы сохраняются через %s", (via) => {
    expect(k.execute("task.pause", { scope }).status).toBe("ok");
    expect(k.execute("campaign.pause", { scope: { campaign: "c1" } }).status).toBe("ok");
    const actor = BY_CHANNEL[via];
    for (const name of ["task.resume", "campaign.resume"]) {
      const r = k.execute(name, { actor, scope: name === "task.resume" ? scope : { campaign: "c1" } });
      expect(r).toMatchObject({ status: "rejected", event_id: null, error: { code: "unknown_operation", retryable: true } });
    }
    expect(task()).toEqual({ phase: "review", rev: 2, block_reason: "paused_by_owner" });
    expect(k.row("SELECT state, rev FROM campaign")).toEqual({ state: "paused", rev: 2 });
    expect(counts()).toEqual({ commands: 2, events: 2, intents: 0 });
  });

  it.each(["ui", "tool", "scheduler", "federation"] as const)("(P7-06b) переход в accepted закрыт через %s", (via) => {
    const actor = BY_CHANNEL[via];
    const r = k.execute("task.transition", { scope, payload: { to: "accepted" }, actor, expected_rev: 1 });
    // У автоматизации и узла нет буквы субъекта в `task.update`: их отказ — права, постоянный, и он сохраняется.
    const denied = via === "scheduler" || via === "federation";
    const refusal = denied
      ? { code: "permission_denied", params: { reason: "unknown_action_for_subject" }, retryable: false }
      : { code: "transition_not_available", params: { from: "review", to: "accepted" }, retryable: false };
    expect(r).toMatchObject({ status: "rejected", event_id: null, error: refusal });
    expect(task()).toEqual({ phase: "review", rev: 1, block_reason: null });
    expect(counts()).toEqual({ commands: 1, events: 0, intents: 0 });
  });

  it("автор передаёт работу на ревью", () => {
    k.seedTask("w", { phase: "work" });
    k.seedAttempt("w", "att-dev", "running");
    expect(k.execute("task.transition", { scope: { task: "w" }, actor: agent("dev"), expected_rev: 1, payload: { to: "review" } }))
      .toMatchObject({ status: "ok", new_rev: 2 });
    expect(counts()).toEqual({ commands: 1, events: 1, intents: 0 });
  });

  it.each([["review", "accepted"], ["work", "review"]])("CLI A0 без права %s → %s", (phase, to) => {
    k.close();
    // P3B-13: у защищённой операции обработчик готовит изменение после цели; подготовка и считает вход в него.
    const factory = operations.transitionPreparation;
    const calls = vi.fn();
    const observer = vi.spyOn(operations, "transitionPreparation").mockImplementation((deps) => {
      const prepare = factory(deps);
      return (input) => {
        calls();
        return prepare(input);
      };
    });
    try {
      k = createOpsKit();
    } finally {
      observer.mockRestore();
    }
    k.seedCampaign("c1");
    k.seedTask("t", { phase });
    const r = k.execute("task.transition", { command_id, scope, actor: ANON, expected_rev: 1, payload: { to } });
    expect(r).toMatchObject({ status: "rejected", event_id: null, error: { code: "permission_denied", retryable: false, params: { reason: "assurance_too_low" } } });
    expect(calls).toHaveBeenCalledTimes(0);
    expect(task()).toEqual({ phase, rev: 1, block_reason: null });
    expect(counts()).toEqual({ commands: 1, events: 0, intents: 0 });
    k.execute("task.transition", { scope, actor: OWNER, payload: { to } });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("выдача права не меняет сохранённый отказ, смена to не переиспользует ID", () => {
    k.close();
    let granted = false;
    k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: granted ? OPEN_LAYERS : { ...OPEN_LAYERS, role: { allow: [] } } }) });
    k.seedCampaign("c1");
    k.seedTask("t", { phase: "work" });
    k.seedAttempt("t", "att-dev", "running");
    const send = (to: string) => k.execute("task.transition", { command_id, scope, actor: agent("dev"), payload: { to } });
    expect(send("review").error?.code).toBe("permission_denied");
    granted = true;
    expect(send("review").error?.code).toBe("permission_denied");
    expect(send("accepted").error?.code).toBe("command_id_reused");
    expect(counts()).toEqual({ commands: 1, events: 0, intents: 0 });
    expect(k.execute("task.transition", { scope, actor: agent("dev"), payload: { to: "review" } }).status).toBe("ok");
  });
});
