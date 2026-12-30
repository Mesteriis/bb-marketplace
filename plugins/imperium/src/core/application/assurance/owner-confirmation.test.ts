import type { Tx } from "../../storage/unit-of-work.ts";
import { expect, it } from "vitest";
import type { OwnerBinding, OwnerConfirmation } from "../../ports/owner-verifier.ts";
import { ownerVerifier as createVerifier, withOwnerConfirmation as issue } from "./owner-confirmation.ts";
import { buildProof, count, createEnv, envelope, KDF, ownerKey, T0, verifierDeps } from "../../../../tests/support/assurance-kit.ts";
import { recordCommand } from "../../storage/command-log.ts";
import { verifyOwnerProof, verifyOwnerProofTx, settleApproval, type VerifiedOwner } from "./owner-proof.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import { ownerChannel } from "../../../../tests/support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

const forged = { assurance: "A2", env_mode: "P", level: "advisory", proof_kind: "primary", operation: "task.reassign" } as const;
const binding: OwnerBinding = { taskId: "t1", attemptId: "a1", action: "reassign" };
const literal = { owner: { assurance: "A2", proof_kind: "primary" }, taskId: "t1", attemptId: "a1" };

type Instance = ReturnType<typeof createVerifier>;
function genuine(name: string, fn: (ownerVerifier: Instance, tx: Tx, verified: VerifiedOwner) => void, payload?: unknown) {
  const { env, verifier, command, proof } = signed(name, payload);
  try {
    expect(verifier.run((tx, verify) => {
      const result = verify(proof, command, "grant.expand");
      if (!result.ok) throw new Error(result.code);
      fn(verifier, tx, result.value);
    }).ok).toBe(true);
  } finally {
    env.st.close();
  }
}

it("P3D-04b: одноразовая привязка фиксируется при выдаче", () => genuine("task.reassign", (ownerVerifier, tx, verified) => {
  const input = { ...binding };
  expect(issue(ownerVerifier, tx, verified, input, token => {
    input.taskId = "t2";
    expect(JSON.stringify(token)).toBe("{}");
    expect(ownerVerifier.consume({ ...token }, binding)).toBe(false);
    expect(ownerVerifier.consume(token, input)).toBe(false);
    expect(ownerVerifier.consume(token, { ...binding, attemptId: "a2" })).toBe(false);
    expect(ownerVerifier.consume(token, { ...binding, action: "accept_result" })).toBe(false);
    expect(ownerVerifier.consume(token, binding)).toBe(true);
    return ownerVerifier.consume(token, binding);
  })).toBe(false);
}));

it("P3D-04b: выход и исключение отзывают даже неиспользованный токен", () => genuine("task.reassign", (ownerVerifier, tx, verified) => {
  const saved = issue(ownerVerifier, tx, verified, binding, token => token);
  expect(ownerVerifier.consume(saved, binding)).toBe(false);
  return genuine("task.reassign", (ownerVerifier, tx, verified) => {
    let escaped: OwnerConfirmation | undefined;
    expect(() => issue(ownerVerifier, tx, verified, binding, token => {
      escaped = token;
      throw new Error("rollback");
    })).toThrow("rollback");
    expect(escaped).toBeDefined();
    expect(ownerVerifier.consume(escaped, binding)).toBe(false);
  });
}));

it("P3D-04b: операция ограничивает действие до вызова обработчика", () => genuine("task.reassign", (ownerVerifier, tx, verified) => {
  const accept = { ...binding, action: "accept_result" } as const;
  const missing = { assurance: "A2", env_mode: "P", level: "advisory", proof_kind: "primary" } as const;
  for (const invalid of [missing as VerifiedOwner, { ...forged, operation: "unknown" }]) {
    let calls = 0;
    for (const requested of [binding, accept]) {
      expect(() => issue(ownerVerifier, tx, invalid, requested, () => ++calls)).toThrow("owner_action_mismatch");
    }
    expect(calls).toBe(0);
  }

  expect(() => issue(ownerVerifier, tx, verified, accept, () => expect.fail())).toThrow("owner_action_mismatch");
  genuine("result.accept_override", (ownerVerifier, tx, override) => {
    expect(() => issue(ownerVerifier, tx, override, binding, () => expect.fail())).toThrow("owner_action_mismatch");
    expect(issue(ownerVerifier, tx, override, accept, token => ownerVerifier.consume(token, accept))).toBe(true);
  });
}));

it("P3D-04b: приведение типа не даёт прав", () => genuine("task.reassign", ownerVerifier => {
  for (const token of [null, undefined, "token", true, literal, literal as unknown as OwnerConfirmation]) {
    expect(ownerVerifier.consume(token, binding)).toBe(false);
  }
}));

function signed(name: string, payload: unknown = { taskId: "t1", attemptId: "a1", operation: "not.the.name" }) {
  const env = createEnv();
  const key = ownerKey(env);
  giveOwnerKey(env.uow, key.public_key, KDF, T0);
  const command = envelope({ name, payload });
  return { env, command, verifier: createVerifier(verifierDeps(env), () => T0), proof: buildProof(env, key, command) };
}

it.each([
  ["task.reassign", "reassign", "accept_result"],
  ["result.accept_override", "accept_result", "reassign"],
] as const)("T856: одно чтение подписанного имени %s, подтверждение и повтор команды", (name, action, other) => {
  const { env, command, proof, verifier: ownerVerifier } = signed(name);
  const hash = "a".repeat(64);
  const stored = { status: "ok", entity_refs: [], event_id: "ev-1" };
  let reads = 0;
  const input = { ...command, get name() { return ++reads === 1 ? name : "other"; } };
  try {
    expect(ownerVerifier.run((tx, verify) => {
      const result = verify(proof, input, "grant.expand", hash);
      if (!result.ok) throw new Error(result.code);
      expect(reads).toBe(1);
      expect(result.value.operation).toBe(name);
      expect(result.value.level).toBe("advisory");
      let calls = 0;
      expect(() => issue(ownerVerifier, tx, result.value, { ...binding, action: other }, () => ++calls)).toThrow("owner_action_mismatch");
      expect(calls).toBe(0);
      issue(ownerVerifier, tx, result.value, { ...binding, action }, token => {
        expect(ownerVerifier.consume(token, { ...binding, action })).toBe(true);
        expect(ownerVerifier.consume(token, { ...binding, action })).toBe(false);
      });
      recordCommand(tx, { commandId: command.command_id, name, actor: { ...command.actor }, issuedAt: T0 }, { request_hash: hash, result: stored });
      settleApproval(tx, command.command_id, "ok", T0);
    }).ok).toBe(true);
    const replay = ownerVerifier.run((tx, verify) => {
      const result = verify(proof, command, "grant.expand", hash);
      refused(ownerVerifier, tx, result.ok ? result.value : result, { ...binding, action });
      return result;
    });
    expect(replay).toEqual({ ok: true, value: { ok: false, code: "command_replayed", stored } });
    expect(count(env, "approval")).toBe(1);
  } finally {
    env.st.close();
  }
});

it.each(["task.reassign", "result.accept_override"])("T856 B5: подмена подписанного имени %s не создаёт approval", name => {
  const { env, command, proof, verifier: ownerVerifier } = signed(name);
  try {
    const changed = { ...command, name: name === "task.reassign" ? "result.accept_override" : "task.reassign" };
    const result = ownerVerifier.run((tx, verify) => {
      const rejected = verify(proof, changed, "grant.expand");
      const action = changed.name === "task.reassign" ? "reassign" : "accept_result";
      refused(ownerVerifier, tx, rejected.ok ? rejected.value : rejected, { ...binding, action });
      return rejected;
    });
    expect(result).toMatchObject({ ok: true, value: { ok: false, code: "bad_signature" } });
    expect(count(env, "approval")).toBe(0);
  } finally {
    env.st.close();
  }
});

function refused(v: Instance, tx: Tx, value: unknown, target: OwnerBinding, error = "owner_action_mismatch") {
  let calls = 0;
  expect(() => issue(v, tx, value as VerifiedOwner, target, () => ++calls)).toThrow(error);
  expect(calls).toBe(0);
}

for (const [name, action] of [["task.reassign", "reassign"], ["result.accept_override", "accept_result"]] as const) {
  const target = { ...binding, action };
  it(`P3D-04d B1: происхождение и экземпляр ${name}`, () => {
    const other = signed(name);
    try {
      const projection = verifyOwnerProof(verifierDeps(other.env), other.proof, other.command, "grant.expand", T0);
      if (!projection.ok) throw new Error(projection.code);
      genuine(name, (v, tx, value) => {
        expect(Object.isFrozen(value)).toBe(true);
        for (const fake of [
          { ...forged, operation: name }, { ...value }, JSON.parse(JSON.stringify(value)), Object.create(value),
          new Proxy(value, { get() { throw new Error("read"); } }), { ...projection.value, operation: name },
        ]) refused(v, tx, fake, target);
        refused(other.verifier, tx, value, target);
        issue(v, tx, value, target, token => {
          expect(other.verifier.consume(token, target)).toBe(false);
          expect(v.consume(token, target)).toBe(true);
        });
      });
    } finally { other.env.st.close(); }
  });

  it(`P3D-04d B1: свободная проверка с зависимостями вызывающего ${name}`, () => {
    const { env, command, proof, verifier } = signed(name);
    try {
      expect(verifier.run(tx => {
        const r = verifyOwnerProofTx(tx, verifierDeps(env), proof, command, "grant.expand", T0);
        if (!r.ok) throw new Error(r.code);
        refused(verifier, tx, r.value, target);
      }).ok).toBe(true);
    } finally { env.st.close(); }
  });

  it(`P3D-04d B2: чужая Tx и settle ${name}`, () => {
    genuine(name, (v, tx, value) => {
      genuine(name, (_, foreign) => refused(v, foreign, value, target, "owner_not_verified"));
      settleApproval(tx, "01930000-0000-7000-8000-000000000001", "ok", T0);
      refused(v, tx, value, target, "owner_not_verified");
    });
  });

  it.each([true, false])(`P3D-04d B2: выход из Tx ${name}, rollback=%s`, rollback => {
    const { env, verifier, proof, command } = signed(name);
    let saved!: () => void;
    try {
      const run = () => verifier.run((tx, verify) => {
        const r = verify(proof, command, "grant.expand");
        if (!r.ok) throw new Error(r.code);
        saved = () => refused(verifier, tx, r.value, target, "owner_not_verified");
        if (rollback) throw new Error("rollback");
      });
      if (rollback) expect(run).toThrow("rollback");
      else expect(run().ok).toBe(true);
      saved();
      if (rollback) expect(verifier.run((tx, verify) => {
        const r = verify(proof, command, "grant.expand");
        if (!r.ok) throw new Error(r.code);
        saved();
        return issue(verifier, tx, r.value, target, token => verifier.consume(token, target));
      })).toEqual({ ok: true, value: true });
    } finally { env.st.close(); }
  });

  it(`P3D-04d B3: снимок цели ${name}`, () => {
    const payload = { taskId: "t1", attemptId: "a1" };
    genuine(name, (v, tx, value) => {
      payload.taskId = "t2";
      refused(v, tx, value, { ...target, ...payload }, "owner_not_verified");
      refused(v, tx, value, { ...target, attemptId: "a2" }, "owner_not_verified");
      let reads = 0;
      const input = { ...target, get taskId() { return ++reads === 1 ? "t1" : "t2"; } };
      const token = issue(v, tx, value, input, t => {
        expect([v.consume(t, target), v.consume(t, target)]).toEqual([true, false]);
        return t;
      });
      expect(reads).toBe(1);
      expect(v.consume(token, target)).toBe(false);
    }, payload);
  });

  it(`P3D-04d B3: цель читается из проверенных байтов ${name}`, () => {
    const { env, command, verifier, proof } = signed(name);
    let reads = 0;
    const input = { ...command, get payload() {
      return ++reads === 1 ? command.payload : { taskId: "t2", attemptId: "a1" };
    } };
    try {
      expect(verifier.run((tx, verify) => {
        const r = verify(proof, input, "grant.expand");
        if (!r.ok) throw new Error(r.code);
        refused(verifier, tx, r.value, { ...target, taskId: "t2" }, "owner_not_verified");
        return issue(verifier, tx, r.value, target, token => verifier.consume(token, target));
      })).toEqual({ ok: true, value: true });
      expect(reads).toBe(1);
    } finally { env.st.close(); }
  });

  it.each([{}, { taskId: "", attemptId: "a1" }, { taskId: "t1", attemptId: "" }])(
    `P3D-04d B3: нет цели ${name} %j`, payload => genuine(name, (v, tx, value) => {
      refused(v, tx, value, target, "owner_not_verified");
    }, payload));

  it(`P3D-04d B4: рекурсивное изъятие из геттера ${name}`, () => {
    genuine(name, (v, tx, value) => {
      const input = { ...target, get taskId() {
        issue(v, tx, value, target, token => expect(v.consume(token, target)).toBe(true));
        return "t1";
      } };
      refused(v, tx, value, input);
    });
  });

  it.each([true, false])(`P3D-04d B4: одно право ${name}, исключение=%s`, fail => {
    genuine(name, (v, tx, value) => {
      let saved: unknown;
      const run = () => issue(v, tx, value, target, token => {
        saved = token;
        refused(v, tx, value, target);
        if (fail) throw new Error("callback");
      });
      if (fail) expect(run).toThrow("callback");
      else run();
      refused(v, tx, value, target);
      expect(v.consume(saved, target)).toBe(false);
    });
  });
}
