// T1558: доказательство своей фразой над одной командой — по контексту, который только что назвал сервер.
import type { SessionContextError, SessionContextResult } from "../../core/application/assurance/owner-session.ts";
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import { phraseSeed, strongEnough } from "./phrase.ts";
import { signApproval, type SignedCommand } from "./sign-approval.ts";

/** Почему команда не ушла. `changed` — сервер уже спрашивает иначе, чем ждало окно. */
export type OwnerRefusal = SessionContextError | "cancelled" | "changed" | "unreachable" | "context_incomplete" | "kdf_params_weak";

export type Proved = { readonly ok: true; readonly proof: OwnerProof } | { readonly ok: false; readonly code: OwnerRefusal };

export async function proveByPhrase(answer: SessionContextResult, phrase: string, command: SignedCommand): Promise<Proved> {
  if (!answer.ok) return { ok: false, code: answer.code };
  const { credential_id, cluster_id, node_id, kdf_params, now } = answer.value;
  if (credential_id === "" || cluster_id === "" || node_id === "") return { ok: false, code: "context_incomplete" };
  if (!strongEnough(kdf_params)) return { ok: false, code: "kdf_params_weak" };
  const seed = await phraseSeed(phrase, kdf_params);
  try {
    return { ok: true, proof: signApproval(command, seed, { credentialId: credential_id, clusterId: cluster_id, nodeId: node_id, now }) };
  } finally {
    seed.fill(0);
  }
}

