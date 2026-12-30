// P31-05b (8): состояние собственного узла для диагностики — только чтение. Ключей, путей и текстов ошибок в ответе нет;
// транспорт добавляет P4-14.
import type { NodeIdentityState } from "../../ports/node-identity.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { isLocalNodeAdmitted, readNodeRows, type NodeLocalDeps } from "../ops/node-local.ts";

export interface LocalNodeView {
  readonly nodeId: string | null;
  readonly instanceUuid: string | null;
  /** Код состояния идентичности текущего старта. */
  readonly identity: NodeIdentityState["status"];
  /** Только при готовой идентичности. */
  readonly fingerprint: string | null;
  /** Значение строки реестра; `null` — строки нет. */
  readonly admission: string | null;
  /** Значение общего предиката, а не поля строки. */
  readonly admitted: boolean;
}

export function readLocalNode(reader: SqlReader, identity: NodeIdentityState, fingerprintOf: NodeLocalDeps["fingerprintOf"]): LocalNodeView {
  const rows = readNodeRows(reader);
  const own = rows.nodes.find((node) => node.node_id === rows.meta?.nodeId);
  return {
    nodeId: rows.meta?.nodeId ?? null,
    instanceUuid: rows.meta?.instanceUuid ?? null,
    identity: identity.status,
    fingerprint: identity.status === "ready" ? identity.fingerprint : null,
    admission: own?.admission ?? null,
    admitted: isLocalNodeAdmitted(rows, identity, fingerprintOf),
  };
}
