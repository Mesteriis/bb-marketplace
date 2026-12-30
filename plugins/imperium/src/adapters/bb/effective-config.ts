// Чтения хоста для фактической конфигурации (P6A-04): только через порты и только чтение — ни один нативный путь и
// общий конфиг провайдера не пишется. Отказ или исключение порта — «ответа нет», а не пустой список.
import type { Answer, ThreadFact, VisibleSkill } from "../../core/capabilities/effective/ports.ts";
import type { CatalogEntry } from "../../core/capabilities/skills/delivery.ts";
import type { AdapterResult, CallOptions, ProvidersPort, ThreadsPort } from "../../core/ports/index.ts";
import { readSkillCatalog, type CatalogPort } from "./skills-catalog.ts";

export interface ConfigReadPorts {
  readonly providers: Pick<ProvidersPort, "listModels" | "checkExecutablePresent">;
  readonly skills: CatalogPort;
  readonly threads: Pick<ThreadsPort, "getThread">;
}

async function answerOf<T>(read: () => Promise<AdapterResult<T>>): Promise<Answer<T>> {
  try {
    const result = await read();
    return result.ok ? { ok: true, value: result.value } : { ok: false };
  } catch {
    // Текст исключения хоста может нести путь: наружу идёт только «ответа нет».
    return { ok: false };
  }
}

export interface HostSources {
  readonly models: Answer<readonly string[]>;
  readonly executablePresent: Answer<boolean>;
  readonly catalog: Answer<readonly CatalogEntry[]>;
}

export async function readHostSources(
  ports: Pick<ConfigReadPorts, "providers" | "skills">,
  /** `skills` — регистрации привязанных навыков; нет поля — читается весь каталог. */
  target: { readonly providerId: string; readonly hostId: string | null; readonly skills?: readonly string[] },
  options?: CallOptions,
): Promise<HostSources> {
  return {
    models: await answerOf(() => ports.providers.listModels(target.providerId, options)),
    executablePresent: await answerOf(() => ports.providers.checkExecutablePresent(target.providerId, target.hostId, options)),
    catalog: await answerOf(() => readSkillCatalog(ports.skills, options, target.skills === undefined ? undefined : new Set(target.skills))),
  };
}

/** Видимые навыки по регистрациям; хэш есть только у полностью прочитанного дерева. Порядок задаёт сборка снимка. */
const visibleOf = (catalog: readonly CatalogEntry[]): VisibleSkill[] =>
  catalog.flatMap((entry) => entry.sources.map((s) => ("tree_hash" in entry ? { id: s.id, name: s.name, tree_hash: entry.tree_hash } : { id: s.id, name: s.name })));

export interface ThreadFacts {
  readonly thread: Answer<ThreadFact>;
  readonly visible_skills: Answer<readonly VisibleSkill[]>;
}

export async function readThreadFacts(ports: ConfigReadPorts, threadId: string, options?: CallOptions): Promise<ThreadFacts> {
  const thread = await answerOf(() => ports.threads.getThread({ threadId }, options));
  const catalog = await answerOf(() => readSkillCatalog(ports.skills, options));
  return {
    thread: thread.ok ? { ok: true, value: { model: thread.value.model, providerId: thread.value.providerId } } : thread,
    visible_skills: catalog.ok ? { ok: true, value: visibleOf(catalog.value) } : catalog,
  };
}
