import { z } from "zod";
import { roleSelection, serverPair, type RoleResources } from "./role-resources.ts";

export const ROLE_DUTIES_LIMIT = 1_000;
export const ROLE_INSTRUCTIONS_LIMIT = 3_000;

export const roleTexts = z.strictObject({
  duties: z.string().max(ROLE_DUTIES_LIMIT),
  instructions: z.string().max(ROLE_INSTRUCTIONS_LIMIT),
});

export type RoleTexts = z.infer<typeof roleTexts>;

export const roleVersionBody = roleTexts.extend({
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

export const attemptRoleVersion = z.strictObject({
  roleId: z.string(), version: z.int().positive(), roleHash: z.string(), briefHash: z.string(), profileRevisionId: z.string(),
  selected: roleSelection.optional(),
});
export type AttemptRoleVersion = z.infer<typeof attemptRoleVersion>;

export interface RoleDetails extends RoleResources {
  readonly currentVersion: RoleVersion;
  readonly versions: readonly RoleVersion[];
  readonly typicalDuties: readonly string[];
}
