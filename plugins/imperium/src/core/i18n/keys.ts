// Aggregator of i18n key areas (owner: P3A). One line per area; the closed key list is the union of the areas.
import { COMMON_KEYS } from "./keys/common.ts";
import { STATUS_KEYS } from "./keys/status.ts";
import { APPLICATION_KEYS } from "./keys/application.ts";
import { UI_SHELL_KEYS } from "./keys/ui-shell.ts";
import { BLOCKED_KEYS } from "./keys/blocked.ts";
import { BACKUP_KEYS } from "./keys/backup.ts";
import { FEDERATION_KEYS } from "./keys/federation.ts";
import { ORCHESTRATION_KEYS } from "./keys/orchestration.ts";
import { UI_OWNER_KEYS } from "./keys/ui-owner.ts";
import { UI_CAMPAIGNS_KEYS } from "./keys/ui-campaigns.ts";
import { UI_S1_KEYS } from "./keys/ui-s1.ts";
import { UI_ROSTER_KEYS } from "./keys/ui-roster.ts";
import { UI_DIAGNOSTICS_KEYS } from "./keys/ui-diagnostics.ts";
import { UI_PROJECTS_KEYS } from "./keys/ui-projects.ts";
import { UI_RIGHT_KEYS } from "./keys/ui-right.ts";

export const AREAS = {
  common: COMMON_KEYS,
  status: STATUS_KEYS,
  "ui-shell": UI_SHELL_KEYS,
  application: APPLICATION_KEYS,
  blocked: BLOCKED_KEYS,
  backup: BACKUP_KEYS,
  federation: FEDERATION_KEYS,
  orchestration: ORCHESTRATION_KEYS,
  "ui-projects": UI_PROJECTS_KEYS,
  "ui-right": UI_RIGHT_KEYS,
  "ui-owner": UI_OWNER_KEYS,
  "ui-campaigns": UI_CAMPAIGNS_KEYS,
  "ui-s1": UI_S1_KEYS,
  "ui-roster": UI_ROSTER_KEYS,
  "ui-diagnostics": UI_DIAGNOSTICS_KEYS,
} as const;

export type I18nKey = (typeof AREAS)[keyof typeof AREAS][number];

/** Union of the areas in order; a key present in two areas is an error that names the key. */
export function mergeKeyAreas(areas: Readonly<Record<string, readonly string[]>>): string[] {
  const owner = new Map<string, string>();
  for (const [area, keys] of Object.entries(areas)) {
    for (const key of keys) {
      const first = owner.get(key);
      if (first !== undefined) throw new Error(`i18n: ключ «${key}» объявлен дважды: в областях «${first}» и «${area}»`);
      owner.set(key, area);
    }
  }
  return [...owner.keys()];
}

export const ALL_KEYS: readonly I18nKey[] = mergeKeyAreas(AREAS) as I18nKey[];
