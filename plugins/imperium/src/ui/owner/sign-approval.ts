// Подтверждение владельца (ADR-0011 §2.3, D805, D1204). Подписываемое собирается из того же конверта, что уходит в вызов:
// ревизия берётся из него же, `null` — явным значением. Строку для подписи и хэш тела строят те же функции, которыми
// проверяет сервер. Подписывается только то, что сервер спрашивает фразой: приёмка и смена включённой защиты.
import { ADMIN_PROOF_MAX_MS, proofMessage, signedPayload, type OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import type { CommandEnvelope } from "../../core/application/envelope.ts";
import { randomHex, sign, type Seed } from "./crypto.ts";

const NONCE_BYTES = 16;

export type SignedCommand = Pick<CommandEnvelope, "command_id" | "name" | "scope" | "payload" | "expected_rev">;

export interface SigningContext {
  readonly credentialId: string;
  readonly clusterId: string;
  readonly nodeId: string;
  /** Время сервера, мс UTC. */
  readonly now: number;
}

/** `seed` — из фразы владельца; здесь не сохраняется. Срок — предел сервера. */
export function signApproval(command: SignedCommand, seed: Seed, context: SigningContext): OwnerProof {
  const sent = {
    payload_hash: signedPayload(command.payload).hash, expected_rev: command.expected_rev ?? null, nonce: randomHex(NONCE_BYTES),
    not_after: context.now + ADMIN_PROOF_MAX_MS, cluster_id: context.clusterId, node_id: context.nodeId,
  };
  const signature = sign(seed, proofMessage({ ...sent, command_id: command.command_id, name: command.name, scope: command.scope }));
  return { ...sent, credential_id: context.credentialId, signature, kind: "primary" };
}
