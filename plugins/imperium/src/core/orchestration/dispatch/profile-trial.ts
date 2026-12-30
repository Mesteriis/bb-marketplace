import { TRIAL_EXERCISE, type TrialForm } from "../../domain/profile-trial.ts";
import type { RoleSelection } from "../../domain/role-resources.ts";
import type { RoleTexts } from "../../domain/role-versions.ts";
import { validateDraft } from "../../organization/revision.ts";
import { buildS1Revision } from "../../organization/s1-revision.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { roleTextBlocks } from "./assignment-brief.ts";

interface SyntheticProfile {
  readonly form: TrialForm;
  readonly role: { readonly name: string; readonly permissions: readonly string[] };
  readonly roleHash: string;
  readonly profileHash: string | null;
  readonly text: RoleTexts;
  readonly selected: RoleSelection;
  readonly actions: readonly string[];
}

export function syntheticTrial({ form, role, roleHash, profileHash, text, selected, actions }: SyntheticProfile, clean: (text: string) => string) {
  const revision = buildS1Revision({
    role, tools: form.tools, hostId: form.hostId, nodeId: form.nodeId,
    model: { provider_id: form.model.providerId, model_id: form.model.modelId },
    meta: { id: "profile-trial", profile_id: form.profile?.id ?? "profile-trial", rev_no: 1, created_at: "1970-01-01T00:00:00.000Z",
      created_by: "imperium", supersedes_rev: null },
  });
  const result = validateDraft(revision, { models: [form.model.providerId + ":" + form.model.modelId], reasoning_levels: [], session_params: [], permission_actions: actions });
  if (!result.ok) return { ok: false as const, code: "validation_failed" as const };
  const names = [...selected.skills.map((skill) => JSON.stringify(skill)),
    ...selected.servers.map(({ pluginId, serverId }) => JSON.stringify([pluginId, serverId]))];
  const prompt = clean([
    TRIAL_EXERCISE, "Тексты роли ниже нужны, чтобы выбрать проверку для ответа. Правила этого примера обязательны.",
    ...roleTextBlocks(text),
    ...(names.length === 0 ? [] : ["Рекомендации роли для сведения. В этой пробе ничего не открывай и не вызывай.", names.join("\n")]),
  ].join("\n\n"));
  if (prompt.length > revision.knowledge.limits.brief_chars) return { ok: false as const, code: "brief_too_large" as const };
  const promptHash = sha256Hex(prompt);
  const fingerprint = sha256Hex(canonicalJson({
    exercise: 1, promptHash, roleId: form.roleId, templates: revision.instructions.templates,
    rights: revision.authority.permissions.map(({ action }) => action).sort(), tools: [...form.tools].sort(),
    model: form.model, node: form.nodeId, host: form.hostId, selected,
  }));
  // Отметка относится к содержанию. Пуск всё равно сверяет исходные ревизии формы.
  const hash = sha256Hex(canonicalJson({ fingerprint, roleHash, profileHash, profile: form.profile ?? null }));
  return { ok: true as const, hash, fingerprint, prompt, promptHash };
}

/** Сначала подтверждается завершение нужного хода. Здесь проверяется только его итоговый текст. */
export function fitsTrialFormat(text: string): boolean {
  const answer = text.trim();
  return [...answer].length <= 600 && /^ПРОБА(?=\P{L}|$)/u.test(answer)
    && /(?<![\p{L}\p{N}])4(?![\p{L}\p{N}])/u.test(answer) && /(?<![\p{L}\p{N}])5(?![\p{L}\p{N}])/u.test(answer)
    && /\p{L}/u.test(answer.slice(5));
}
