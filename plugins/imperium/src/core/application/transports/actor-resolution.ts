// P3B-05, P3B-05d: граница субъекта (ADR-0006 §2, ADR-0011 §1, §1а). Транспорт получает у неё только свидетельство канала —
// то, что подал хост; кто действует, с каким уровнем и на каком основании, `subject.ts` устанавливает в транзакции команды.
// Поля тела запроса здесь не читаются.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { OwnerProof } from "../assurance/owner-proof.ts";
import { isAutomationPolicy } from "../automation-policies.ts";
import type { ChannelEvidence, CommandScope } from "../envelope.ts";
import { nonEmpty } from "../ops/shared.ts";
import { operationError } from "../errors.ts";
import type { ResultError } from "../result.ts";
import { checkedId, establishSubject, permanentId, type Establishment, type SubjectConfig } from "../subject.ts";

export { checkedId };

const refused = (field: string): { readonly ok: false; readonly error: ResultError } =>
  ({ ok: false, error: operationError("invalid_envelope", { field }) });

/** Порт происхождения удостоверения узла. Удостоверения создаёт и порт подаёт ингресс федерации (P31-03). */
export interface PeerCredentials {
  /** Узел удостоверения из своего реестра; для всего иного — `undefined`. */
  readonly nodeOf: (credential: unknown) => string | undefined;
}

/** Без функции перечня подтверждённых провайдеров нет: исполнитель остаётся `claimed`. */
export type SubjectBoundaryDeps = Omit<SubjectConfig, "attestedProviders"> & {
  readonly attestedProviders?: SubjectConfig["attestedProviders"];
  /** Без порта способность «узел» отказывает всем. */
  readonly peerCredentials?: PeerCredentials;
};

/** Что подаёт хост каждым внешним каналом. */
export interface EvidenceContexts {
  /** Доказательство владельца как пришло от панели; проверяется в транзакции команды. */
  readonly rpc: { readonly proof?: OwnerProof };
  readonly cli: { readonly env: Readonly<Record<string, string | undefined>> };
  /** Тред и его настройки получены от хоста вызова инструмента. */
  readonly tool: { readonly threadId?: unknown; readonly provider?: unknown; readonly model?: unknown };
}

export type Transport = keyof EvidenceContexts;

export type Issue = { readonly ok: true; readonly evidence: ChannelEvidence } | { readonly ok: false; readonly error: ResultError };

export interface SubjectBoundary {
  /** Свидетельство внешнего канала: база не читается, субъект и уровень не называются. */
  evidence<T extends keyof EvidenceContexts>(transport: T, ctx: EvidenceContexts[T]): Issue;
  /** Внутренняя способность «автоматизация»: только имя из перечня политик. */
  automation(policy: string): Issue;
  /** Внутренняя способность «узел»: только по удостоверению, прошедшему проверку происхождения. */
  peer(credential: unknown): Issue;
  /** Тот самый объект, что выдал этот экземпляр: копия, расширение и чужое свидетельство им не являются. */
  owns(value: unknown): value is ChannelEvidence;
  /**
   * Постоянный идентификатор владельца, когда значение — свидетельство панели этого экземпляра; иначе `undefined`. Для входов
   * владельца вне `execute`: контекст подписи и смена защиты.
   */
  panelOwner(value: unknown): string | undefined;
  establish(reader: SqlReader, evidence: ChannelEvidence, scope?: CommandScope): Establishment;
  /**
   * То же свидетельство панели с ответом «да» окна системы на названную команду. Зовёт только транспорт после ответа
   * программы проверки присутствия; чужое и не панельное свидетельство — `undefined`.
   */
  confirmed(evidence: ChannelEvidence, commandId: string): ChannelEvidence | undefined;
}

type Fields<T> = T extends ChannelEvidence ? Omit<T, keyof T & symbol> : never;

/** Владелец экземпляра, когда значение — выданное им свидетельство панели и его идентификатор постоянный. */
function panelOwnerOf(issued: WeakSet<object>, ownerId: string, value: unknown): string | undefined {
  return issued.has(value as object) && (value as ChannelEvidence).channel === "rpc" ? permanentId(ownerId) : undefined;
}

/** Сбой порта — отказ: происхождение не проверено. */
function credentialNode(port: PeerCredentials | undefined, credential: unknown): string | undefined {
  try {
    return permanentId(port?.nodeOf(credential));
  } catch {
    return undefined;
  }
}

/** Без функции перечня — пустой перечень: `attested` не получает никто. */
const configOf = (deps: SubjectBoundaryDeps): SubjectConfig => ({ ...deps, attestedProviders: deps.attestedProviders ?? (() => []) });

type Issuer = (fields: Fields<ChannelEvidence>) => Issue;

type External = { readonly [T in keyof EvidenceContexts]: (ctx: EvidenceContexts[T]) => Issue };

/** Свидетельства внешних каналов из того, что подал хост. */
function externalChannels(issue: Issuer, nodeId: string): External {
  return {
    rpc: ({ proof }) => issue(proof === undefined ? { channel: "rpc" } : { channel: "rpc", proof }),
    cli: ({ env }) => {
      const raw = env.BB_THREAD_ID;
      if (raw === undefined || raw === "") return issue({ channel: "cli" });
      const threadId = checkedId(raw);
      return threadId === undefined ? refused("actor.thread_ref") : issue({ channel: "cli", threadId });
    },
    tool: (ctx) => {
      const threadId = checkedId(ctx.threadId);
      if (threadId === undefined) return refused("actor.thread_ref");
      const provider = checkedId(ctx.provider);
      if (provider === undefined) return refused("actor.provider");
      const model = nonEmpty.safeParse(ctx.model).data;
      return issue({ channel: "tool", nodeId, threadId, provider, ...(model === undefined ? {} : { model }) });
    },
  };
}

/** Панельное свидетельство этого экземпляра с «да» окна системы; чужое и не панельное — `undefined`. */
function withAnswer(issued: WeakSet<object>, issue: Issuer, evidence: ChannelEvidence, commandId: string): ChannelEvidence | undefined {
  if (!issued.has(evidence) || evidence.channel !== "rpc") return undefined;
  const again = issue({ channel: "rpc", ...(evidence.proof === undefined ? {} : { proof: evidence.proof }), confirmed: commandId });
  return again.ok ? again.evidence : undefined;
}

/** Экземпляр границы: создаётся композицией один раз и передаётся потребителям свидетельств. */
export function createSubjectBoundary(deps: SubjectBoundaryDeps): SubjectBoundary {
  // Зависимости читаются один раз: дописанное в объект после сборки не действует.
  const config = configOf(deps);
  const { peerCredentials } = deps;
  const issued = new WeakSet<object>();
  const issue: Issuer = (fields) => {
    const evidence = Object.freeze(fields) as unknown as ChannelEvidence;
    issued.add(evidence);
    return { ok: true, evidence };
  };
  const external = externalChannels(issue, config.nodeId);
  return {
    evidence: (transport, ctx) => (Object.hasOwn(external, transport) ? external[transport](ctx) : refused("transport")),
    automation: (policy) => (isAutomationPolicy(policy) ? issue({ channel: "automation", policy }) : refused("actor.id")),
    peer: (credential) => {
      const id = credentialNode(peerCredentials, credential);
      return id === undefined ? refused("actor.id") : issue({ channel: "peer", nodeId: id });
    },
    owns: (value): value is ChannelEvidence => issued.has(value as object),
    panelOwner: (value) => panelOwnerOf(issued, config.ownerId, value),
    establish: (reader, evidence, scope) => establishSubject(reader, evidence, config, scope),
    confirmed: (evidence, commandId) => withAnswer(issued, issue, evidence, commandId),
  };
}
