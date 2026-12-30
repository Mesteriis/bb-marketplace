// Что панели нужно знать до подписи фразой (`owner.session.context`): действующий ключ, параметры вывода, кластер, узел и
// время сервера. Это не операция `execute`: зовёт только RPC панели.
import type { OwnerAssuranceLevel, OwnerConfirm } from "./levels.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ChannelEvidence } from "../envelope.ts";
import type { SubjectBoundary } from "../transports/actor-resolution.ts";
import type { KdfParams } from "./crypto-port.ts";
import type { VerifierDeps } from "./owner-proof.ts";
import { fingerprintOf, ownerState } from "./setup.ts";

export interface OwnerSessionDeps extends Pick<VerifierDeps, "uow" | "clusterId" | "nodeId"> {
  readonly boundary: Pick<SubjectBoundary, "panelOwner">;
}

export type SessionContextError = "transport_not_allowed" | "unconfigured" | "no_active_credential" | "storage_unavailable";
export interface OwnerSessionContext {
  readonly credential_id: string;
  /** Отпечаток действующего открытого ключа. */
  readonly fingerprint: string;
  readonly kdf_params: KdfParams;
  readonly cluster_id: string;
  readonly node_id: string;
  /** Время сервера, мс UTC. */
  readonly now: number;
}
export type SessionContextResult = (
  | { readonly ok: true; readonly value: OwnerSessionContext }
  | { readonly ok: false; readonly code: SessionContextError }
) & {
  /** Уровень подтверждения (ADR-0011 §4а): его добавляет транспорт панели, ему известна метка среды. Нет поля — не назван. */
  readonly level?: OwnerAssuranceLevel;
  /** Что спрашивают при приёмке (D1204): добавляет транспорт панели и в ответ, и в отказ. */
  readonly confirm?: OwnerConfirm;
};

interface Credential {
  readonly id: string;
  readonly public_key: string;
  readonly kdf_params: string;
}

/** Действующий ключ либо причина, по которой его нет. */
function activeCredential(reader: SqlReader): Credential | "unconfigured" | "no_active_credential" {
  const found = reader.get<Credential>(
    "SELECT id, public_key, kdf_params FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1",
  );
  return found ?? (ownerState(reader) === "unconfigured" ? "unconfigured" : "no_active_credential");
}

export function ownerSessionContext(
  deps: OwnerSessionDeps, input: { readonly evidence: ChannelEvidence; readonly now: number },
): SessionContextResult {
  if (deps.boundary.panelOwner(input.evidence) === undefined) return { ok: false, code: "transport_not_allowed" };
  const run = deps.uow.run((tx): SessionContextResult => {
    const credential = activeCredential(tx);
    if (typeof credential === "string") return { ok: false, code: credential };
    const { salt, N, r, p } = JSON.parse(credential.kdf_params) as KdfParams;
    const value = {
      credential_id: credential.id, fingerprint: fingerprintOf(credential.public_key), kdf_params: { salt, N, r, p },
      cluster_id: deps.clusterId, node_id: deps.nodeId, now: input.now,
    };
    return { ok: true, value };
  });
  return run.ok ? run.value : { ok: false, code: "storage_unavailable" };
}
