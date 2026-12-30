// P31-05b: локальный допуск собственного узла (ADR-0001, D594, D733 п. 5, D749 п. 5). Один набор условий у операции допуска и
// у предиката «узел допущен»: второго перечня нет. Идентичность текущего старта и функцию отпечатка подаёт композиция; закрытый
// ключ сюда не попадает.
import { z } from "zod";
import type { NodeIdentityState } from "../../ports/node-identity.ts";
import { appendEvent } from "../../storage/journal.ts";
import { readMeta, type MetaRecord } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { parsePayload } from "./shared.ts";

export interface NodeLocalDeps {
  /** Состояние идентичности текущего старта. */
  readonly identity: () => NodeIdentityState;
  /** Отпечаток открытого ключа (`core/federation/fingerprint.ts`). */
  readonly fingerprintOf: (publicKey: string) => string | null;
}

/** Строка `cluster_node` собственного узла в тех полях, которые определяют допуск. */
export interface LocalNodeRow {
  readonly node_id: string;
  readonly cluster_id: string;
  readonly role: string;
  readonly key_fingerprint: string;
  readonly identity_pubkey: string | null;
  readonly instance_uuid: string | null;
  readonly admission: string;
}

export interface NodeRows {
  readonly meta: MetaRecord | null;
  readonly clusters: number;
  readonly nodes: readonly LocalNodeRow[];
  /** Активные строки ключа собственного узла. */
  readonly keys: readonly { readonly fingerprint: string; readonly public_key: string }[];
}

export function readNodeRows(reader: SqlReader): NodeRows {
  const meta = readMeta(reader);
  const record = meta.ok ? meta.value : null;
  return {
    meta: record,
    clusters: reader.get<{ n: number }>("SELECT count(*) AS n FROM cluster")!.n,
    nodes: reader.all<LocalNodeRow>("SELECT node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission FROM cluster_node"),
    keys: reader.all<{ fingerprint: string; public_key: string }>("SELECT fingerprint, public_key FROM node_key WHERE node_id = ? AND state = 'active'", [record?.nodeId ?? ""]),
  };
}

export type NodeConditions =
  | { readonly ok: true; readonly expected: LocalNodeRow; readonly own: LocalNodeRow | undefined }
  | { readonly ok: false; readonly code: "not_standalone" | "node_identity_pending" | "node_key_missing" | "node_state_conflict" };

const refusal = (code: Extract<NodeConditions, { ok: false }>["code"]): NodeConditions => ({ ok: false, code });

/** Чистая одиночная установка: пересчёт доступности доказывает управляющий узел именно по ней. */
const standalone = (rows: NodeRows): rows is NodeRows & { readonly meta: MetaRecord } =>
  rows.meta !== null && rows.meta.role === "standalone" && rows.meta.clusterId === null && rows.clusters === 0;

/** Достоверная связь всех звеньев: идентичность старта — `meta` — активная строка ключа — отпечаток её открытого ключа. */
function activeKey({ keys }: NodeRows, meta: MetaRecord, identity: NodeIdentityState, fingerprintOf: NodeLocalDeps["fingerprintOf"]) {
  const [key, second] = keys;
  if (identity.status !== "ready" || meta.keyState !== "ok" || key === undefined || second !== undefined) return undefined;
  const own = identity.nodeId === meta.nodeId && identity.instanceUuid === meta.instanceUuid;
  const printed = fingerprintOf(key.public_key);
  return own && printed === key.fingerprint && printed === identity.fingerprint ? key : undefined;
}

/**
 * Условия допуска и его использования — одна функция (D749): порядок отказов — таблица карточки. `expected` — то, что пишет
 * допуск; `own` — своя строка реестра, если есть.
 */
export function localNodeConditions(rows: NodeRows, identity: NodeIdentityState, fingerprintOf: NodeLocalDeps["fingerprintOf"]): NodeConditions {
  if (!standalone(rows)) return refusal("not_standalone");
  const { meta, nodes } = rows;
  if (identity.status === "pending") return refusal("node_identity_pending");
  const key = activeKey(rows, meta, identity, fingerprintOf);
  if (key === undefined) return refusal("node_key_missing");
  // Чужую строку с допуском пересчёт принял бы за допущенный узел.
  if (nodes.some((node) => node.node_id !== meta.nodeId)) return refusal("node_state_conflict");
  const expected: LocalNodeRow = {
    node_id: meta.nodeId, cluster_id: meta.instanceUuid, role: "controller", key_fingerprint: key.fingerprint,
    identity_pubkey: key.public_key, instance_uuid: meta.instanceUuid, admission: "admitted",
  };
  return { ok: true, expected, own: nodes[0] };
}

const matches = (own: LocalNodeRow, expected: LocalNodeRow): boolean =>
  (Object.keys(expected) as (keyof LocalNodeRow)[]).every((column) => own[column] === expected[column]);

/**
 * Собственный узел допущен. Единственный предикат: ручная выдача (P3D-10) и снятие удержания эффектов (P3D-01d) берут его,
 * своего не пишут. Старый допуск при ином, неготовом или отсутствующем ключе не действует.
 */
export function isLocalNodeAdmitted(rows: NodeRows, identity: NodeIdentityState, fingerprintOf: NodeLocalDeps["fingerprintOf"]): boolean {
  const conditions = localNodeConditions(rows, identity, fingerprintOf);
  return conditions.ok && conditions.own !== undefined && matches(conditions.own, conditions.expected);
}

/** Строка реестра своего узла: пишут ручной допуск и самодопуск при старте. */
function insertOwnRow(tx: Tx, row: LocalNodeRow, now: number, createdBy: string): void {
  tx.run(
    "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission, link_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'up', ?, ?, ?)",
    [row.node_id, row.cluster_id, row.role, row.key_fingerprint, row.identity_pubkey, row.instance_uuid, row.admission, now, now, createdBy],
  );
}

/**
 * Свой узел одиночной установки допускается сам при старте (D1181): по тем же условиям, что `node.admit_local`, с ключом этого
 * запуска. В своей допущенной строке обновляется только перевыпущенный ключ; иную строку не трогает.
 */
export function admitOwnNode(tx: Tx, deps: NodeLocalDeps, now: number, newId: () => string): void {
  const conditions = localNodeConditions(readNodeRows(tx), deps.identity(), deps.fingerprintOf);
  if (!conditions.ok) return;
  const { expected, own } = conditions;
  let rev = 1;
  if (own === undefined) insertOwnRow(tx, expected, now, "orchestration");
  else {
    const rekeyed = { ...own, key_fingerprint: expected.key_fingerprint, identity_pubkey: expected.identity_pubkey };
    if (matches(own, expected) || !matches(rekeyed, expected)) return;
    tx.run("UPDATE cluster_node SET key_fingerprint = ?, identity_pubkey = ?, rev = rev + 1, updated_at = ? WHERE node_id = ?",
      [expected.key_fingerprint, expected.identity_pubkey, now, expected.node_id]);
    rev = tx.get<{ rev: number }>("SELECT rev FROM cluster_node WHERE node_id = ?", [expected.node_id])!.rev;
  }
  appendEvent(tx, {
    id: newId(), originNodeId: expected.node_id, sourceTs: now, receivedTs: now, confidence: "observed",
    actor: { kind: "system", id: "orchestration" }, action: "node.admit_local", reason: "startup", correlationId: newId(),
    entityRefs: [{ type: "cluster_node", id: expected.node_id, rev }], result: "ok",
    payload: { node_id: expected.node_id, fingerprint: expected.key_fingerprint, admission: expected.admission },
  });
}

const Payload = z.strictObject({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) });

/** Тело и область: общая проверка области узел отбрасывает, поэтому цель доказывается здесь по конверту. */
function admissionRequest(ctx: OperationContext, rows: NodeRows): string {
  const { fingerprint } = parsePayload(Payload, ctx);
  if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
  const { scope } = ctx.envelope;
  if (Object.keys(scope).length !== 1 || scope.node === undefined || scope.node !== rows.meta?.nodeId) reject("scope_mismatch");
  return fingerprint;
}

function conditionsOrReject(rows: NodeRows, deps: NodeLocalDeps): Extract<NodeConditions, { ok: true }> {
  const conditions = localNodeConditions(rows, deps.identity(), deps.fingerprintOf);
  if (conditions.ok) return conditions;
  // Идентичность ещё получается: повтор новой командой пройдёт.
  return conditions.code === "node_identity_pending" ? rejectTemporary("node_identity_pending") : reject(conditions.code);
}

export function nodeAdmitLocal(deps: NodeLocalDeps): OperationHandler {
  return (ctx) => {
    const rows = readNodeRows(ctx.tx);
    const fingerprint = admissionRequest(ctx, rows);
    const { expected, own } = conditionsOrReject(rows, deps);
    if (own !== undefined && !matches(own, expected)) reject("node_state_conflict");
    if (fingerprint !== expected.key_fingerprint) reject("fingerprint_mismatch");
    if (own !== undefined) reject("already_admitted");
    insertOwnRow(ctx.tx, expected, ctx.now, ctx.actor.id);
    return {
      entityRefs: [{ type: "cluster_node", id: expected.node_id, rev: 1 }], newRev: 1,
      payload: { node_id: expected.node_id, fingerprint, admission: expected.admission },
    };
  };
}
