import { z } from "zod";
import { appliedToolsetFiles } from "./role-toolset-settings.ts";
import { serverPair } from "../../core/domain/role-resources.ts";

export const Strings = z.array(z.string());
const Skill = z.object({ name: z.string(), plugin: z.string().nullable(), path: z.string() });
const Choices = z.object({ skills: Strings, servers: z.array(serverPair), builtins: Strings, bridge: Strings, strict: z.boolean() });
export const ContractInput = z.object({ cwd: z.string(), selected: Choices, skills: z.array(Skill), legacyBuiltins: z.boolean(), languageFallback: z.literal(true).optional(), previous: appliedToolsetFiles.optional() });
export const roleToolsetContract = {
  warmClaudeProbe: {
    input: z.object({}),
    output: z.object({ warmed: z.literal(true) }),
  },
  prepareRoleToolset: {
    input: ContractInput,
    output: z.object({ missing: Strings, baseHead: z.string(), applied: appliedToolsetFiles.optional() }),
  },
  roleToolsetCopyClean: {
    input: z.object({ cwd: z.string(), heads: z.array(z.string().regex(/^[a-f0-9]{40,64}$/u)).max(2), baseBranch: z.string().optional(), accepted: z.boolean().optional(), applied: appliedToolsetFiles.optional() }),
    output: z.object({ clean: z.boolean(), reason: z.literal("toolset_cleanup_base_missing").optional() }),
  },
};
