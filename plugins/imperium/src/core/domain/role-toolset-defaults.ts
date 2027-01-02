import { z } from "zod";
import type { RoleToolset } from "./role-toolset.ts";

export const ROLE_BUILTINS = ["Bash", "Edit", "Glob", "Grep", "Read", "Skill", "WebFetch", "WebSearch", "Write"] as const;
export const roleBuiltins = z.array(z.enum(ROLE_BUILTINS)).max(ROLE_BUILTINS.length)
  .refine(items => new Set(items).size === items.length);

export const CODE_GRAPH_TOOL = "imperium_code_graph";
export const ROLE_CODE_GRAPH = { pluginId: "imperium", serverId: "code-graph" } as const;

type Builtin = (typeof ROLE_BUILTINS)[number];

const READ = ["Glob", "Grep", "Read"] as const;
/** Файл стадии сдают коммитом: Bash нужен каждому автору, не только разработчику. */
const AUTHOR = ["Bash", "Edit", ...READ, "Write"] as const;
/** Имя, под которым навык знает BB. */
const TEST = ["superpowers:test-driven-development"];

export function defaultRoleToolset(roleId: string): (RoleToolset & { builtins: Builtin[] }) | undefined {
  switch (roleId) {
    case "imperium-analyst":
    case "imperium-lead": return { strict: true, builtins: [...AUTHOR], skills: [], servers: [], bridge: [] };
    case "imperium-acceptor": return { strict: true, builtins: [...READ], skills: [], servers: [], bridge: [] };
    case "imperium-architect": return { strict: true, builtins: ["Bash", "Edit", ...READ, "Skill", "Write"],
      skills: ["api-and-interface-design", "architecture-principles"], servers: [], bridge: [CODE_GRAPH_TOOL] };
    case "imperium-developer": return { strict: true, builtins: ["Bash", "Edit", ...READ, "Skill", "Write"],
      skills: [...TEST], servers: [], bridge: [CODE_GRAPH_TOOL] };
    case "imperium-reviewer": return { strict: true, builtins: ["Bash", ...READ, "Skill"], skills: ["code-quality"], servers: [], bridge: [CODE_GRAPH_TOOL] };
    case "imperium-tester": return { strict: true, builtins: ["Bash", "Edit", ...READ, "Skill", "Write"],
      skills: [...TEST], servers: [], bridge: [] };
    default: return undefined;
  }
}

const LANGUAGES = [
  ["go", /\.go$/u, /^(go\.mod|go\.work)$/u],
  ["typescript", /\.[cm]?tsx?$/u, /^tsconfig(?:\.[\w.-]+)?\.json$/u],
  ["python", /\.py$/u, /^pyproject\.toml$/u],
  ["rust", /\.rs$/u, /^Cargo\.toml$/u],
] as const;

/** При равном числе файлов предпочтение у языка с манифестом, затем действует порядок перечня. */
export function projectLanguageSkill(paths: readonly string[]): string | undefined {
  const clean = new Set(paths.filter(path => !/(^|\/)(node_modules|vendor|\.venv|target|dist)\//u.test(path)));
  const found = LANGUAGES.map(([skill, source, manifest]) => {
    let count = 0;
    let declared = false;
    for (const path of clean) {
      const file = path.slice(path.lastIndexOf("/") + 1);
      if (source.test(file)) count++;
      if (manifest.test(file)) declared = true;
    }
    return { skill, count, declared };
  }).sort((a, b) => b.count - a.count || Number(b.declared) - Number(a.declared))[0];
  return found && (found.count > 0 || found.declared) ? found.skill : undefined;
}
