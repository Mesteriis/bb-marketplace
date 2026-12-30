import { putMeta } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

/** Общий запрет backend и gateway, включая выданные ранее credentials и lease субъекта. */
export function authorityRevoked(reader: SqlReader, subject: string): boolean {
  return reader.get("SELECT 1 FROM meta WHERE key=?", [`revoked:${subject}`]) !== undefined;
}

/** Отзыв на локальной границе не доказывает применение запрета на другом узле. */
export function revokeAuthority(tx: Tx, subject: string, now: number, remoteNodeId?: string) {
  putMeta(tx, `revoked:${subject}`, "1", { now, createdBy: "orchestration" });
  tx.run("UPDATE permission_grant SET revoked_at=?, updated_at=?, rev=rev+1 WHERE subject=? AND revoked_at IS NULL", [now, now, subject]);
  return remoteNodeId === undefined ? { outcome: "confirmed" } as const :
    { outcome: "revocation_unconfirmed", nodeId: remoteNodeId, i18n_key: "orchestration.revocation_unconfirmed" } as const;
}

/** Проверяется перед каждым использованием права, в том числе из ранее выданной сессии. */
export function withAuthority<T>(reader: SqlReader, subject: string, use: () => T) {
  return authorityRevoked(reader, subject) ? { status: "rejected", code: "revoked" } as const : use();
}
