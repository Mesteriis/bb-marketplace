import type { OwnerBinding, OwnerConfirmation, OwnerVerifier } from "../../ports/owner-verifier.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { createProofScope, type VerifiedOwner, type VerifierDeps } from "./owner-proof.ts";

const instances = new WeakMap<OwnerVerifier, {
  take: ReturnType<typeof createProofScope>["take"];
  active: WeakMap<object, OwnerBinding>;
}>();

/** Единственная пара для экземпляра приложения. Потребитель получает только порт consume. */
export function ownerVerifier(deps: VerifierDeps, now: () => number) {
  const { run, take } = createProofScope(deps, now);
  const active = new WeakMap<object, OwnerBinding>();
  const verifier = Object.freeze({
    run,
    consume(token: unknown, binding: OwnerBinding): boolean {
      if (typeof token !== "object" || token === null) return false;
      const { taskId, attemptId, action } = binding;
      const grant = active.get(token);
      if (!grant || grant.taskId !== taskId || grant.attemptId !== attemptId || grant.action !== action) return false;
      return active.delete(token);
    },
  });
  instances.set(verifier, { take, active });
  return verifier;
}

/** На Mac уровень остаётся advisory («не гарантировано»). */
export function withOwnerConfirmation<T>(
  verifier: OwnerVerifier, tx: Tx, verified: VerifiedOwner, binding: OwnerBinding, fn: (token: OwnerConfirmation) => T,
): T {
  const instance = instances.get(verifier);
  if (!instance) throw new Error("owner_action_mismatch");
  const grant = instance.take(tx, verified, binding);
  const token = Object.freeze({}) as OwnerConfirmation;
  instance.active.set(token, grant);
  try {
    return fn(token);
  } finally {
    instance.active.delete(token);
  }
}
