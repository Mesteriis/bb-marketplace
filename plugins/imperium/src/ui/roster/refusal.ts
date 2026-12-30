// The words of a refused roster command (P4-15). A refusal of a right names its cause in `params.reason`
// (`proof_ttl_too_long`, `assurance_too_low` come as `permission_denied`); lists come as JSON.
import { afterColon, catalogueText } from "../refusal-text.ts";
import type { Refusal } from "./roster-commands.ts";
import { parseList } from "./server-lists.ts";
import type { RosterTranslator } from "./text.ts";

const LISTS = {
  validation_failed: { param: "paths_json", key: "roster.refused.paths", name: "paths" },
  rights_outside_template: { param: "actions_json", key: "roster.refused.actions", name: "actions" },
} as const;

function listed(t: RosterTranslator, { code, params }: Refusal): string | undefined {
  if (!Object.hasOwn(LISTS, code)) return undefined;
  const { param, key, name } = LISTS[code as keyof typeof LISTS];
  const list = parseList(params?.[param]);
  return list === null ? undefined : t(key, { [name]: list.join(", ") });
}

function reasonOf(t: RosterTranslator, { code, params = {} }: Refusal): string {
  if (code === "invalid_payload" && (params.field === "duties" || params.field === "instructions")) {
    return t("roster.role.invalidText", { field: t(`roster.role.${params.field}`) });
  }
  const values = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, String(value)]));
  const cause = values["reason"];
  const keys = [...(cause === undefined ? [] : [`owner.reason.${cause}`, `permission.reason.${cause}`]), `error.${code}`];
  for (const key of keys) {
    const text = catalogueText(t, key, values);
    if (text !== undefined) return afterColon(text);
  }
  return t("roster.refused.unknown");
}

export const refusalText = (t: RosterTranslator, refusal: Refusal): string => listed(t, refusal) ?? t("roster.refused", { reason: reasonOf(t, refusal) });
