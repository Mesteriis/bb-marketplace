import { z } from "zod";
import { resourceName, serverPair, SERVER_STATES, ROLE_SKILL_LIMIT, ROLE_SERVER_LIMIT, type RoleSelection } from "./role-resources.ts";
import { attemptRoleVersion } from "./role-versions.ts";

const MAX_RECOMMENDATIONS = ROLE_SKILL_LIMIT + ROLE_SERVER_LIMIT;
const resourceIndex = z.int().min(1).max(MAX_RECOMMENDATIONS);

export const RESOURCE_STATUSES = ["read", "seen", "used", "unavailable", "skipped"] as const;
export const resourceReports = z.array(z.strictObject({ index: resourceIndex, status: z.enum(RESOURCE_STATUSES) })).max(MAX_RECOMMENDATIONS)
  .describe("Необязательный самоотчёт по индексам рекомендаций из поручения");
export type ResourceReport = z.infer<typeof resourceReports>[number];

export function recommendationsOf(selection: RoleSelection) {
  return [
    ...selection.skills.map((name, offset) => ({ kind: "skill" as const, index: offset + 1, name })),
    ...selection.servers.map((pair, offset) => ({ kind: "server" as const, index: selection.skills.length + offset + 1, ...pair })),
  ];
}

const pair = z.strictObject({ providerId: resourceName.nullable(), model: resourceName.nullable() });
export const SKILL_SCOPES = ["bb-builtin", "bb-project", "bb-user", "provider-project", "provider-user", "shared-project", "shared-user", "plugin"] as const;
export const observedSkill = z.strictObject({
  id: resourceName, name: resourceName, scope: z.enum(SKILL_SCOPES), pluginId: resourceName.nullable(),
  providers: z.array(resourceName).max(MAX_RECOMMENDATIONS), registrySkillId: resourceName.nullable(), treeHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});
export const observedServer = serverPair.extend({ state: z.enum([...SERVER_STATES, "absent"]) }).strict();
export const roleCatalogObservation = z.strictObject({
  observed: pair.nullable(), skills: z.array(observedSkill).nullable(), servers: z.array(observedServer).nullable(),
});
export type RoleCatalogObservation = z.infer<typeof roleCatalogObservation>;

const recommendation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("skill"), index: resourceIndex, name: resourceName }),
  serverPair.extend({ kind: z.literal("server"), index: resourceIndex }).strict(),
]);
export const attemptRoleObservation = z.strictObject({
  delivery: z.enum(["prepared", "sent"]),
  recommendations: z.array(recommendation).max(MAX_RECOMMENDATIONS),
  requested: pair,
  observed: pair.nullable(),
  catalog: roleCatalogObservation.omit({ observed: true }).extend({ at: z.number(), source: z.literal("bb"), late: z.boolean().optional() }).nullable(),
  reported: resourceReports,
  reportedAt: z.number().nullable(),
});
export type AttemptRoleObservation = z.infer<typeof attemptRoleObservation>;
export const roleAttemptReply = z.strictObject({ observation: attemptRoleObservation, version: attemptRoleVersion }).nullable();
