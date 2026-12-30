// Входные данные тестов фактической конфигурации: ревизия профиля, ответы источников, привязки навыков.
import { validRevisionRaw, setIn } from "../../organization/fixtures.ts";
import { AgentProfileRevisionSchema, type AgentProfileRevision } from "../../organization/revision.ts";
import { binding, record } from "../skills/fixtures.ts";

type Raw = Record<string, unknown>;
export const answer = <T>(value: T) => ({ ok: true as const, value });
export const silent = { ok: false as const };

/** Опубликованная ревизия: два навыка (`a` обязательный, `b` по запросу), одно разрешение инструмента, два действия. */
export function revision(edit: Record<string, unknown> = {}): AgentProfileRevision {
  const raw = validRevisionRaw();
  setIn(raw, "state", "published");
  setIn(raw, "content_hash", "c".repeat(64));
  setIn(raw, "skills", ["a", "b"]);
  setIn(raw, "mcp", { grants: ["g1"] });
  setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]);
  for (const [path, value] of Object.entries(edit)) setIn(raw, path, value);
  return AgentProfileRevisionSchema.parse(raw);
}

export const bindings = (): Raw[] => [binding("a", { mode: "mandatory" }), binding("b")];
export const catalog = () => [record("a"), record("b")];

export const grant = (over: Raw = {}) => ({ grant: "g1", binding_key: "jira", tool: "search", schema_hash: "s1", observed_schema_hash: "s1", healthy: true, mode: "auto" as const, ...over });

/** Все источники ответили и всё подтверждено. */
export function sources(over: Raw = {}): Raw {
  return {
    models: answer(["claude-sonnet-5-5"]),
    executablePresent: answer(true),
    catalog: answer(catalog()),
    bindings: answer(bindings()),
    mcp: answer({ delivery: "native_gateway", grants: [grant()] }),
    launch: answer({ allowed: true }),
    actions: answer([{ action: "result.report", allowed: true }, { action: "review.verify", allowed: true }]),
    bundle: answer({ available: true, hash: "bundle-1" }),
    capacity: answer(true),
    isolation: answer({ enforced: false, evidence_ref: null }),
    ...over,
  };
}

/** Наблюдение после старта: всё, что подано, совпадает с запрошенным. */
export function observed(over: Raw = {}): Raw {
  return {
    thread: answer({ model: "claude-sonnet-5-5", providerId: "anthropic" }),
    visible_skills: answer([{ id: "reg-a", name: "навык-a", tree_hash: "a".repeat(64) }, { id: "reg-b", name: "навык-b", tree_hash: "a".repeat(64) }]),
    contributions: answer({ tools: ["jira__search"], instructions_hash: "i1", mcp_servers: ["imperium"], mcp_delivery: "native_gateway" }),
    ambient: answer([]),
    ...over,
  };
}

export const HEADER = {
  id: "cfg-1", attempt_id: "at-1", profile_revision_id: "rev-01", node_id: "n1", host_id: "h1", adapter_version: "a1", sdk_version: "0.6.255", taken_at: 100,
};

/** sha256 дерева из одного `SKILL.md` с текстом «# Отладка\n», посчитан отдельным SHA-256 (skills-catalog.test.ts). */
export const DEBUG_TREE = "221450eb624df981791633595da7ff48ef45d519a7d95affb7982ca8a5c6d4ba";

/** Двойник портов хоста: `calls` получает имя каждого обращения, в том числе к методам, которых двойник не знает. */
export function hostPorts(skills: readonly string[], over: Raw = {}, calls: string[] = []) {
  const ok = (value: unknown) => Promise.resolve({ ok: true as const, value });
  const methods: Raw = {
    listModels: () => ok(["claude-sonnet-5-5"]),
    checkExecutablePresent: () => ok(true),
    listSkills: () => ok(skills.map((id) => ({ id: `reg-${id}`, name: `навык-${id}` }))),
    listSkillFiles: () => ok({ files: ["SKILL.md"], truncated: false }),
    getSkillFileContent: () => ok({ content: "# Отладка\n", truncated: false }),
    getThread: () => ok({ model: "claude-sonnet-5-5", providerId: "anthropic" }),
    ...over,
  };
  const port = new Proxy(methods, {
    get: (target, name: string) => (...args: unknown[]) => {
      calls.push(name);
      return (target[name] as (...a: unknown[]) => unknown)(...args);
    },
  }) as never;
  return { providers: port, skills: port, threads: port };
}
