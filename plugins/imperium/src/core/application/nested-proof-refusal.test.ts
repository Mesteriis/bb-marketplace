// P3B-05d, D818: отказ доказательства из вложенной проверки ведёт себя как внешний — не сохраняется за `command_id`, единица
// откатывается, одноразовое значение не расходуется. Отказ права по существу сохраняется.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, OPEN_LAYERS, type Kit } from "../../../tests/support/ops-kit.ts";
import { buildProof } from "../../../tests/support/assurance-kit.ts";
import { UNFIT_PROOF_REASONS } from "./assurance/owner-proof.ts";
import { OperationError, operationError } from "./errors.ts";
import { createApplication, type Guard } from "./execute.ts";
import { authorizeWithGuard } from "./ops/register.ts";
import { createPermissionGuard } from "./permissions/guard.ts";
import { createOperationRegistry } from "./registry.ts";
import type { PermissionAction } from "./permissions/vocab.ts";

let k: Kit;
beforeEach(() => void (k = createOpsKit()));
afterEach(() => k.close());

const MINUTE = 60_000;
const COMMAND = { command_id: "01930000-0000-7000-9000-0000000000d1", name: "task.probe", scope: {}, payload: {}, issued_at: 1, correlation_id: "c" };
const rows = (table: string) => k.row<{ n: number }>(`SELECT count(*) n FROM ${table}`)!.n;

/** Операция класса `operate`, чей обработчик спрашивает право на вложенное действие тем же путём, что приёмка. */
function probe(guard: Guard, nested: PermissionAction = "acceptance.record") {
  const registry = createOperationRegistry();
  registry.registerOperation("task.probe", (ctx) => {
    const decision = authorizeWithGuard(guard)(ctx, nested);
    if (!decision.allowed) throw new OperationError(operationError("acceptance_not_permitted", { reason: decision.code }));
    return { entityRefs: [] };
  }, "task.update");
  let n = 0;
  return createApplication({
    uow: k.uow, registry, guard, originNodeId: "node-1", now: () => 10_000, newId: () => `n-${++n}`, reportPersistFailure: () => undefined,
    boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
  });
}

/** Двойник проверки права: первичное действие разрешено, вложенное отвечает названной причиной, пока она задана. */
const refusing = (state: { code: string | undefined }): Guard => (request) =>
  request.action === "acceptance.record" && state.code !== undefined ? { allowed: false, code: state.code } : { allowed: true };

const UNFIT = [
  "bad_signature", "credential_revoked", "owner_locked", "payload_mismatch", "proof_expired", "proof_malformed",
  "proof_replayed", "proof_ttl_too_long",
];
const SUBSTANTIVE = [
  "approval_required", "assurance_too_low", "claimed_closed_set", "expired", "explicit_deny", "identity_not_permanent", "not_granted",
  "pause_owned_by_owner", "separation_violation", "transport_not_allowed", "unknown_action", "unknown_action_for_subject",
];

it("закрытый перечень причин годности подписи — литералом", () => {
  expect([...UNFIT_PROOF_REASONS].sort()).toEqual(UNFIT);
});

describe.each(UNFIT)("вложенный отказ доказательства %s", (reason) => {
  it("не сохраняется за командой и не расходует подпись: та же команда потом проходит", () => {
    const state: { code: string | undefined } = { code: reason };
    const app = probe(refusing(state));
    const evidence = k.subjects.rpc(k.subjects.proof(COMMAND));
    expect(app.execute(COMMAND, evidence)).toMatchObject({ status: "rejected", error: { code: "acceptance_not_permitted", retryable: false, params: { reason } } });
    expect([rows("command_log"), rows("approval"), rows("event")]).toEqual([0, 0, 0]);
    state.code = undefined;
    expect(app.execute(COMMAND, evidence).status).toBe("ok");
    expect(k.rows("SELECT outcome FROM approval")).toEqual([{ outcome: "ok" }]);
  });
});

describe.each(SUBSTANTIVE)("вложенный отказ права по существу %s", (reason) => {
  it("сохраняется за командой: повтор отдаёт его же, подпись не расходуется", () => {
    const state: { code: string | undefined } = { code: reason };
    const app = probe(refusing(state));
    const evidence = k.subjects.rpc(k.subjects.proof(COMMAND));
    const refused = app.execute(COMMAND, evidence);
    expect(refused).toMatchObject({ status: "rejected", error: { code: "acceptance_not_permitted", params: { reason } } });
    expect([rows("command_log"), rows("approval")]).toEqual([1, 0]);
    state.code = undefined;
    expect(app.execute(COMMAND, evidence)).toEqual(refused);
  });
});

describe("настоящая проверка права сквозь execute", () => {
  const guard = (): Guard => createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", facts: { resultAuthors: [{ actor_id: "exec-1" }] } }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;

  it("срок вложенной проверки берётся из проверенного снимка, а не повторным чтением доказательства", () => {
    const signed = k.subjects.proof(COMMAND, { ttl: 24 * 60 * MINUTE });
    let reads = 0;
    const shifting = Object.defineProperty({ ...signed }, "not_after", {
      enumerable: true, get: () => (++reads === 1 ? signed.not_after : k.clock.now + MINUTE),
    });
    const app = probe(guard());
    expect(app.execute(COMMAND, k.subjects.rpc(shifting))).toMatchObject({ status: "rejected", error: { params: { reason: "proof_ttl_too_long" } } });
  });
});
