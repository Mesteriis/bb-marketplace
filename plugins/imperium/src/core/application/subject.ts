// Установление субъекта и основания (P3B-05d, выходы (2)–(4)): кто действует, с каким уровнем и на каком основании,
// решает одна функция в транзакции команды по свидетельству канала. Проверка подписи владельца здесь не выполняется —
// она идёт в той же единице после поиска повтора (`execute.ts`). Уровни — ADR-0006 §2, при сомнении ниже.
import { allowsExecutor } from "../domain/executor-providers.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { OwnerProof } from "./assurance/owner-proof.ts";
import { isAutomationPolicy, policyCoversScope, type AutomationPolicy } from "./automation-policies.ts";
import type { ChannelEvidence, CommandActor, CommandScope, EnvMode } from "./envelope.ts";
import type { ErrorParams } from "./result.ts";

// Пробелы, управляющие, форматные и прочие невидимые символы: два «одинаковых» идентификатора не должны различаться ими.
const HIDDEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u;
const MAX_ID = 128;

/** Идентификатор годной формы без изменения (сравнения буквальные) или `undefined`. */
export function checkedId(value: unknown): string | undefined {
  return typeof value !== "string" || value === "" || value.length > MAX_ID || HIDDEN.test(value) ? undefined : value;
}

// Приставки, имена анонимных субъектов и имена политик заняты границей: постоянный идентификатор с ними не совпадает.
// Чужую паузу снимают по одному идентификатору субъекта, поэтому имя политики не получают ни исполнитель, ни владелец, ни узел.
const RESERVED = /^(?:attempt|thread):|^(?:rpc|cli)-unverified$/;
export function permanentId(value: unknown): string | undefined {
  const id = checkedId(value);
  return id === undefined || RESERVED.test(id) || isAutomationPolicy(id) ? undefined : id;
}

export interface SubjectConfig {
  /** Свой узел: треды хоста принадлежат ему. */
  readonly nodeId: string;
  /** Постоянный `actor_id` владельца; выдаётся по запросу с доказательством либо панели при `panelUnsigned`. */
  readonly ownerId: string;
  /** Подтверждение «не спрашивать» (D1181): запрос панели — от владельца; присланное доказательство не читается. */
  readonly panelUnsigned?: boolean | undefined;
  /**
   * Перечень подтверждённых провайдеров (ASR-T9) читается в транзакции команды на каждом вызове (D820): смена действует со
   * следующей команды. Отказ чтения — пустой перечень; значение вне `ATTESTABLE` уровень не повышает.
   */
  readonly attestedProviders: (reader: SqlReader) => readonly string[];
  /**
   * Постоянный `actor_id` исполнителя попытки (ADR-0006 D122); `provider` — из свидетельства канала инструмента. Без значения
   * id производный и непостоянный.
   */
  readonly actorIdOf?: ((reader: SqlReader, attemptId: string, provider: string) => string | undefined) | undefined;
  /** Среда исполнителя из preflight (P3B-06). */
  readonly envMode?: (() => EnvMode | undefined) | undefined;
}

/** Основание вида «попытка». Иные виды добавляют P3B-07d и P3B-11. */
export interface AttemptBasis {
  readonly type: "attempt";
  readonly id: string;
  readonly taskId: string;
  readonly profileRevisionId: string;
}

/** Идентификатор попытки — только у основания вида «попытка»: у иных видов `id` значит другое (P3B-07d, P3B-11). */
export const attemptOfBasis = (basis: AttemptBasis | undefined): string | undefined => (basis?.type === "attempt" ? basis.id : undefined);

export type BasisRead =
  | { readonly kind: "one"; readonly basis: AttemptBasis }
  | { readonly kind: "none" }
  | { readonly kind: "conflict" }
  | { readonly kind: "error" };

const ACTIVE = "'queued', 'dispatching', 'running', 'awaiting_input'";

/** Ровно одна активная текущая попытка треда с действующим назначением; две и более — конфликт. */
export function readBasis(reader: SqlReader, nodeId: string, threadId: string): BasisRead {
  try {
    const rows = reader.all<{ id: string; task_id: string; profile_revision_id: string }>(
      `SELECT a.id AS id, a.task_id AS task_id, s.profile_revision_id AS profile_revision_id FROM execution_attempt a
         JOIN assignment s ON s.id = a.assignment_id AND s.task_id = a.task_id AND s.state IN ('accepted', 'active')
         JOIN task t ON t.id = a.task_id AND t.current_attempt_id = a.id
       WHERE a.thread_node_id = ? AND a.thread_id = ? AND a.execution_state IN (${ACTIVE}) LIMIT 2`,
      [nodeId, threadId],
    );
    const [row, second] = rows;
    if (row === undefined) return { kind: "none" };
    if (second !== undefined) return { kind: "conflict" };
    return { kind: "one", basis: { type: "attempt", id: row.id, taskId: row.task_id, profileRevisionId: row.profile_revision_id } };
  } catch {
    return { kind: "error" };
  }
}

/** Установленный субъект команды. `proof` ещё не проверен: до проверки команда владельца не исполняется. */
export interface Established {
  readonly actor: CommandActor;
  readonly basis: AttemptBasis | undefined;
  readonly proof: OwnerProof | undefined;
  /** Настройки треда от BB, только для субъекта с основанием попытки. */
  readonly toolModel?: { readonly provider: string; readonly model: string | undefined };
  /** Владелец подтверждён без подписи (`panelUnsigned`). */
  readonly unsigned?: true;
  /** Команда, которую окно системы подтвердило (`command_id`). */
  readonly confirmed?: string | undefined;
  /** Постоянный отказ, отложенный до поиска повтора: область команды вне видов политики автоматизации. */
  readonly denied?: "not_granted";
}

export type Establishment =
  | { readonly ok: true; readonly subject: Established }
  | { readonly ok: false; readonly code: "permission_denied" | "invalid_envelope"; readonly params: ErrorParams; readonly retryable: boolean };

const established = (actor: CommandActor, basis?: AttemptBasis, proof?: OwnerProof): Establishment => ({ ok: true, subject: { actor, basis, proof } });
const badId = (): Establishment => ({ ok: false, code: "invalid_envelope", params: { field: "actor.id" }, retryable: false });
/** Конфликт оснований и ошибка чтения закрывают допуск: отказ временный и за `command_id` не сохраняется. */
const closed = (reason: "basis_conflict" | "snapshot_unavailable"): Establishment =>
  ({ ok: false, code: "permission_denied", params: { reason }, retryable: true });

function panel(proof: OwnerProof | undefined, confirmed: string | undefined, config: SubjectConfig): Establishment {
  const unsigned = config.panelUnsigned === true;
  if (!unsigned && proof === undefined) return established({ kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0" });
  const id = permanentId(config.ownerId);
  if (id === undefined) return badId();
  const actor: CommandActor = { kind: "user", id, via: "ui", assurance: "A2" };
  // Без подписи доказательство не выбрасывается: его проверят, если команда требует фразу.
  return unsigned ? { ok: true, subject: { actor, basis: undefined, proof, unsigned, confirmed } } : established(actor, undefined, proof);
}

function cli(threadId: string | undefined, config: SubjectConfig): Establishment {
  const thread = threadId === undefined ? {} : { thread_ref: { nodeId: config.nodeId, localId: threadId } };
  return established({ kind: "user", id: "cli-unverified", via: "cli", assurance: "A0", ...thread });
}

/** Постоянный идентификатор исполнителя: порт читает ту же транзакцию; его отказ — ошибка чтения основания. */
function knownActor(reader: SqlReader, attemptId: string, provider: string, config: SubjectConfig): { id: string | undefined } | undefined {
  try {
    return { id: config.actorIdOf?.(reader, attemptId, provider) };
  } catch {
    return undefined;
  }
}

/** Уровень исполнителя по провайдеру: команда и снимок пуска определяют его одинаково. */
export function executorAssurance(reader: SqlReader, provider: string, attestedProviders: SubjectConfig["attestedProviders"]): "A1attested" | "A1claimed" {
  try {
    return allowsExecutor(provider, attestedProviders(reader)) ? "A1attested" : "A1claimed";
  } catch {
    return "A1claimed";
  }
}

/**
 * Субъект своей попытки. Уровень задаёт только провайдер (ADR-0006 §2, ADR-0011 §1а). Пока порт не назвал постоянный
 * `actor_id`, идентификатор производный и `id_permanent` не ставится: независимость приёмки такому отказывает (P3B-05b).
 */
function executor(reader: SqlReader, thread: CommandActor, basis: AttemptBasis, provider: string, config: SubjectConfig): Establishment {
  const known = knownActor(reader, basis.id, provider, config);
  if (known === undefined) return closed("snapshot_unavailable");
  const id = known.id === undefined ? checkedId(`attempt:${basis.id}`) : permanentId(known.id);
  if (id === undefined) return badId();
  const assurance = executorAssurance(reader, provider, config.attestedProviders);
  const env = config.envMode?.();
  return established({
    ...thread, id, assurance, attempt_id: basis.id,
    ...(env === undefined ? {} : { env_mode: env }), ...(known.id === undefined ? {} : { id_permanent: true }),
  }, basis);
}

function agent(reader: SqlReader, { threadId, provider, model }: Extract<ChannelEvidence, { channel: "tool" }>, config: SubjectConfig): Establishment {
  const thread: CommandActor = {
    kind: "agent", id: `thread:${config.nodeId}:${threadId}`, via: "tool", assurance: "A0",
    thread_ref: { nodeId: config.nodeId, localId: threadId },
  };
  const read = readBasis(reader, config.nodeId, threadId);
  if (read.kind === "conflict") return closed("basis_conflict");
  if (read.kind === "error") return closed("snapshot_unavailable");
  if (read.kind === "none") return established(thread);
  const found = executor(reader, thread, read.basis, provider, config);
  return found.ok ? { ok: true, subject: { ...found.subject, toolModel: { provider, model } } } : found;
}

function automation(policy: AutomationPolicy, scope: CommandScope): Establishment {
  // Приёмка записывает среду принявшего. Шаг конвейера — без гарантии («П»), как и исполнители без изоляции.
  const actor: CommandActor = { kind: "automation", id: policy, via: "scheduler", assurance: "internal", ...(policy === "pipeline" ? { env_mode: "P" } : {}) };
  const subject = { actor, basis: undefined, proof: undefined };
  return { ok: true, subject: policyCoversScope(policy, scope) ? subject : { ...subject, denied: "not_granted" } };
}

/**
 * Одна функция установления: свидетельство уже проверено на принадлежность экземпляру. Область читают только политики
 * автоматизации; не названа — пустая, то есть отказ.
 */
export function establishSubject(reader: SqlReader, evidence: ChannelEvidence, config: SubjectConfig, scope: CommandScope = {}): Establishment {
  switch (evidence.channel) {
    case "rpc":
      return panel(evidence.proof, evidence.confirmed, config);
    case "cli":
      return cli(evidence.threadId, config);
    case "tool":
      return agent(reader, evidence, config);
    case "automation":
      return automation(evidence.policy, scope);
    case "peer":
      return established({ kind: "peer_node", id: evidence.nodeId, via: "federation", assurance: "A3" });
  }
}
