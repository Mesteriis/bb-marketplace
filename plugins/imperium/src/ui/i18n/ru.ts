// Aggregator of Russian string areas (owner: P3A). One line per area; areas are src/ui/i18n/ru/<area>.ts.
import { ALL_KEYS } from "../../core/i18n/index.ts";
import { COMMON_RU } from "./ru/common.ts";
import { STATUS_RU } from "./ru/status.ts";
import { APPLICATION_RU } from "./ru/application.ts";
import { UI_SHELL_RU } from "./ru/ui-shell.ts";
import { BLOCKED_RU } from "./ru/blocked.ts";
import { BACKUP_RU } from "./ru/backup.ts";
import { FEDERATION_RU } from "./ru/federation.ts";
import { ORCHESTRATION_RU } from "./ru/orchestration.ts";
import { UI_CAMPAIGNS_RU } from "./ru/ui-campaigns.ts";
import { UI_S1_RU } from "./ru/ui-s1.ts";
import { UI_ROSTER_RU } from "./ru/ui-roster.ts";
import { UI_DIAGNOSTICS_RU } from "./ru/ui-diagnostics.ts";
import { UI_OWNER_RU } from "./ru/ui-owner.ts";
import { UI_PROJECTS_RU } from "./ru/ui-projects.ts";
import { UI_RIGHT_RU } from "./ru/ui-right.ts";

const AREAS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  common: COMMON_RU,
  status: STATUS_RU,
  "ui-shell": UI_SHELL_RU,
  application: APPLICATION_RU,
  blocked: BLOCKED_RU,
  backup: BACKUP_RU,
  federation: FEDERATION_RU,
  orchestration: ORCHESTRATION_RU,
  "ui-projects": UI_PROJECTS_RU,
  "ui-right": UI_RIGHT_RU,
  "ui-owner": UI_OWNER_RU,
  "ui-campaigns": UI_CAMPAIGNS_RU,
  "ui-s1": UI_S1_RU,
  "ui-roster": UI_ROSTER_RU,
  "ui-diagnostics": UI_DIAGNOSTICS_RU,
};

/** `{name}` or `{name|one|few|many}`: exactly three plural forms. */
export const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)((?:\|[^|{}]*){3})?\}/g;

/** Union of the area catalogues; a key present in two areas is an error that names the key. */
export function mergeCatalogAreas(areas: Readonly<Record<string, Readonly<Record<string, string>>>>): Record<string, string> {
  const merged: Record<string, string> = {};
  const owner = new Map<string, string>();
  for (const [area, strings] of Object.entries(areas)) {
    for (const [key, text] of Object.entries(strings)) {
      const first = owner.get(key);
      if (first !== undefined) throw new Error(`i18n: строка «${key}» задана дважды: в областях «${first}» и «${area}»`);
      owner.set(key, area);
      merged[key] = text;
    }
  }
  return merged;
}

/** The closed key list must equal the catalogue: a missing or an extra key fails with its name. */
export function assertComplete(keys: readonly string[], catalogue: Readonly<Record<string, string>>): void {
  const missing = keys.filter((k) => !Object.hasOwn(catalogue, k));
  if (missing.length > 0) throw new Error(`i18n: нет русской строки для ключей: ${missing.join(", ")}`);
  const known = new Set(keys);
  const extra = Object.keys(catalogue).filter((k) => !known.has(k));
  if (extra.length > 0) throw new Error(`i18n: строки без ключа в ядре: ${extra.join(", ")}`);
  const broken = keys.filter((k) => /[{}]/.test((catalogue[k] ?? "").replace(PLACEHOLDER, "")));
  if (broken.length > 0) throw new Error(`i18n: неверный шаблон (скобки или число форм ≠ 3) у ключей: ${broken.join(", ")}`);
  const empty = keys.filter((k) => (catalogue[k] ?? "").trim() === "");
  if (empty.length > 0) throw new Error(`i18n: пустые строки для ключей: ${empty.join(", ")}`);
}

export const ru: Readonly<Record<string, string>> = mergeCatalogAreas(AREAS);
assertComplete(ALL_KEYS, ru);
