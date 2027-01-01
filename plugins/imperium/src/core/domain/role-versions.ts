import { z } from "zod";
import { bridgeNames, roleSelection, serverPair, type RoleResources, type ResourceTool } from "./role-resources.ts";
import type { RoleToolset } from "./role-toolset.ts";
import { projectLanguageSkill, roleBuiltins } from "./role-toolset-defaults.ts";

export const ROLE_DUTIES_LIMIT = 1_000;
export const ROLE_INSTRUCTIONS_LIMIT = 3_000;

export const roleTexts = z.strictObject({
  duties: z.string().max(ROLE_DUTIES_LIMIT),
  instructions: z.string().max(ROLE_INSTRUCTIONS_LIMIT),
});

export type RoleTexts = z.infer<typeof roleTexts>;

export const roleToolsetFields = {
  strict: z.boolean().optional(), builtins: roleBuiltins.optional(), bridge: bridgeNames.optional(), toolsetOrigin: z.enum(["default", "owner"]).optional(),
};

export const roleVersionBody = roleTexts.extend({
  ...roleToolsetFields,
  roleId: z.string(),
  name: z.string(),
  department: z.string(),
  permissions: z.array(z.string()),
  selected: roleSelection,
  version: z.int().positive(),
  typicalRoleId: z.string().optional(),
  copiedFrom: z.strictObject({
    roleId: z.string(), version: z.int().positive(), skippedServers: z.array(serverPair),
  }).optional(),
});

export type RoleVersionBody = z.infer<typeof roleVersionBody>;
export const roleVersion = roleVersionBody.extend({ hash: z.string() });
export type RoleVersion = z.infer<typeof roleVersion>;

export function roleToolsetOf(version: RoleVersion, paths: readonly string[] = []): RoleToolset {
  const { selected, strict = false, builtins = [], bridge = [], toolsetOrigin } = version;
  const language = toolsetOrigin === "default" && (version.typicalRoleId ?? version.roleId) === "imperium-developer" ? projectLanguageSkill(paths) : undefined;
  const skills = language && !selected.skills.includes(language) ? [...selected.skills, language] : [...selected.skills];
  return { skills, servers: [...selected.servers], strict, builtins: [...builtins], bridge: [...bridge] };
}

export const attemptRoleVersion = z.strictObject({
  roleId: z.string(), version: z.int().positive(), roleHash: z.string(), briefHash: z.string(), profileRevisionId: z.string(),
  selected: roleSelection.optional(),
});
export type AttemptRoleVersion = z.infer<typeof attemptRoleVersion>;

export interface RoleDetails extends RoleResources {
  readonly currentVersion: RoleVersion;
  readonly versions: readonly RoleVersion[];
  readonly typicalDuties: readonly string[];
  readonly defaultToolset?: RoleToolset;
  readonly projectSkill?: string;
  readonly missing?: readonly string[];
  readonly missingServers?: readonly string[];
  readonly bridgeTools?: readonly ResourceTool[];
  readonly previousToolsetReason?: string;
  readonly latestToolset?: { readonly state: "selected" | "full"; readonly missing: readonly string[]; readonly reason?: string };
  readonly startupTokens?: number;
}
