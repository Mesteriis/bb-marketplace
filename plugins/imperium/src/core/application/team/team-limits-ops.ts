// P3B-15: `team.limits.set` (действие `budget.raise`) и `launch.settings.set` (`grant.expand`). Оба действия класса `admin`:
// только пользователь с доказательством основным ключом в самой команде — это проверяет сторож прав до обработчика.
// Обработчик: тело → область → (привязка проектов) → сверка `expected` → запись ключей в транзакции команды. Прежние и новые
// значения идут в тело события операции.
import { z } from "zod";
import { putMetaValue } from "../assurance/setup.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { reject } from "../ops/codes.ts";
import type { OperationDef } from "../ops/register.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import { ATTESTABLE_PROVIDERS } from "../../domain/executor-providers.ts";
import {
  isStored, MAX_ALLOWED_PROJECTS, MAX_LIMIT, MAX_PROJECT_ID, PERMISSION_MODES, SETTING_KEYS,
  storedAllowedProjects, storedAttestedProviders, storedLimit, storedPermissionMode, type Setting, type TeamRole,
} from "./team-limits.ts";

function body<T extends z.ZodType>(ctx: OperationContext, schema: T): z.output<T> {
  const parsed = schema.safeParse(ctx.envelope.payload);
  if (!parsed.success || ctx.envelope.expected_rev !== undefined) return reject("invalid_payload");
  return parsed.data;
}

/** Настройки общие для экземпляра: ни одного ключа области. */
function wholeInstance(ctx: OperationContext): void {
  if (Object.values(ctx.envelope.scope).some((value) => value !== undefined)) reject("scope_mismatch");
}

function write(ctx: OperationContext, setting: Setting, value: string): void {
  putMetaValue(ctx.tx, SETTING_KEYS[setting], value, ctx.now, ctx.actor.id);
}

const outcome = (name: string, previous: unknown, current: unknown): OperationOutcome =>
  ({ entityRefs: [{ type: "setting", id: name, rev: 0 }], payload: { previous, current } });

const count = z.number().int().min(1).max(MAX_LIMIT);
/** `null` в `expected` — «годного сохранённого значения не видел»: оно порчено или отсутствует (D870, D878). */
const LimitsBody = z.strictObject({
  executors: count, reviewers: count, expected: z.strictObject({ executors: count.nullable(), reviewers: count.nullable() }),
});

const seenLimit = (ctx: OperationContext, role: TeamRole, seen: number | null, current: number | null): boolean =>
  seen === current || (seen === null && !isStored(ctx.tx, role));

const setTeamLimits: OperationHandler = (ctx) => {
  const next = body(ctx, LimitsBody);
  wholeInstance(ctx);
  const previous = { executors: storedLimit(ctx.tx, "executors").value, reviewers: storedLimit(ctx.tx, "reviewers").value };
  if (!(["executors", "reviewers"] as const).every((role) => seenLimit(ctx, role, next.expected[role], previous[role]))) {
    reject("team_limits_conflict", previous);
  }
  const current = { executors: next.executors, reviewers: next.reviewers };
  if (canonicalJson(current) !== canonicalJson(previous)) {
    write(ctx, "executors", String(current.executors));
    write(ctx, "reviewers", String(current.reviewers));
  }
  return outcome("team_limits", previous, current);
};

/** Список по возрастанию без повторов — так он хранится и сверяется. */
const canonical = (list: readonly string[]): string[] => [...new Set(list)].sort();

const projectIds = z.array(z.string().min(1).max(MAX_PROJECT_ID)).max(MAX_ALLOWED_PROJECTS);
const providers = z.array(z.enum(ATTESTABLE_PROVIDERS)).refine((list) => new Set(list).size === list.length);
/** `expected` — то, что владелец видел, в том числе негодный сохранённый режим. */
const LaunchBody = z.strictObject({
  permissionMode: z.enum(PERMISSION_MODES), allowedProjects: projectIds, attestedProviders: providers,
  expected: z.strictObject({ permissionMode: z.string(), allowedProjects: z.array(z.string()), attestedProviders: z.array(z.string()) }),
});

/** Чужой режим называется своим кодом раньше остальных отказов тела (карточка, Н4). */
function rejectForeignMode(payload: unknown): void {
  const mode = (payload as { permissionMode?: unknown } | null)?.permissionMode;
  if (typeof mode === "string" && !(PERMISSION_MODES as readonly string[]).includes(mode)) reject("permission_mode_invalid");
}

function requireBound(ctx: OperationContext, ids: readonly string[]): void {
  for (const id of ids) {
    if (ctx.tx.get("SELECT 1 AS x FROM project_binding WHERE bb_project_id = ?", [id]) === undefined) {
      reject("launch_project_unbound", { bb_project_id: id });
    }
  }
}

const setLaunch: OperationHandler = (ctx) => {
  rejectForeignMode(ctx.envelope.payload);
  const next = body(ctx, LaunchBody);
  wholeInstance(ctx);
  const current = {
    permissionMode: next.permissionMode,
    allowedProjects: canonical(next.allowedProjects),
    attestedProviders: canonical(next.attestedProviders),
  };
  requireBound(ctx, current.allowedProjects);
  const stored = [storedPermissionMode(ctx.tx), storedAllowedProjects(ctx.tx), storedAttestedProviders(ctx.tx)] as const;
  const previous = { permissionMode: stored[0].value, allowedProjects: stored[1].value, attestedProviders: stored[2].value };
  const seen = {
    permissionMode: next.expected.permissionMode,
    allowedProjects: canonical(next.expected.allowedProjects),
    attestedProviders: canonical(next.expected.attestedProviders),
  };
  if (canonicalJson(seen) !== canonicalJson(previous)) {
    // Порченый список читается пустым; в отказе он назван негодным (`null`), как порченый предел.
    const told = (at: 1 | 2) => (stored[at].valid ? JSON.stringify(stored[at].value) : null);
    reject("launch_settings_conflict", { permissionMode: previous.permissionMode, allowedProjects: told(1), attestedProviders: told(2) });
  }
  // Порченое значение читается пустым списком: равенство с ним не повод оставить порчу в базе.
  if (stored.some((value) => !value.valid) || canonicalJson(current) !== canonicalJson(previous)) {
    write(ctx, "permissionMode", current.permissionMode);
    write(ctx, "allowedProjects", JSON.stringify(current.allowedProjects));
    write(ctx, "attestedProviders", JSON.stringify(current.attestedProviders));
  }
  return outcome("launch_settings", previous, current);
};

/** Набор определений для `registerCatalogOperations`. */
export function createTeamOperations(): OperationDef[] {
  return [
    { name: "team.limits.set", handler: setTeamLimits, errors: ["invalid_payload", "scope_mismatch", "team_limits_conflict"] },
    {
      name: "launch.settings.set", handler: setLaunch,
      errors: ["invalid_payload", "scope_mismatch", "permission_mode_invalid", "launch_project_unbound", "launch_settings_conflict"],
    },
  ];
}
