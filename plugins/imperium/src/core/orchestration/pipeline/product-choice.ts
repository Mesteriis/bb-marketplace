import { z } from "zod";
import { RequirementChoice, type RequirementPatch } from "../../domain/requirement-choice.ts";
import type { RequirementItem } from "../../domain/pipeline-requirements.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { markdown, parseRequirements } from "./requirements.ts";

export { selectedPatches } from "../../domain/requirement-choice.ts";

const TITLE = /^##\s+Существенный выбор(?:\s+#+)?$/;
const REQUIREMENTS = /^##\s+Требования(?:\s+#+)?$/;
const SECTION = /^##\s/;
const JSON_BLOCK = /^\s*```json\s*\n([\s\S]*?)\n```\s*$/;
type Outcome = { kind: "none" } | { kind: "invalid" } | { kind: "choice"; groups: RequirementChoice[] };

function blockOf(source: string): string | null | undefined {
  const lines = [...markdown(source)];
  const titles = lines.filter(({ line, heading }) => heading && TITLE.test(line));
  if (titles.length === 0) return undefined;
  const start = lines.indexOf(titles[0]!);
  if (titles.length > 1 || !lines.slice(0, start).some(({ line, heading }) => heading && REQUIREMENTS.test(line))) return null;
  const next = lines.findIndex(({ line, heading }, i) => i > start && heading && SECTION.test(line));
  return lines.slice(start + 1, next < 0 ? undefined : next).map(({ line }) => line).join("\n");
}

function readBlock(section: string): unknown {
  const match = JSON_BLOCK.exec(section);
  try { return match && JSON.parse(match[1]!); } catch { return undefined; }
}

const norm = (value: string) => value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
const unique = (values: readonly string[]) => new Set(values).size === values.length;

function differentOptions(group: RequirementChoice): boolean {
  const options = group.alternatives;
  return unique(options.map(({ id }) => id)) && unique(options.map(({ label }) => norm(label)))
    && unique(options.map(({ consequence }) => norm(consequence)))
    && unique(options.map(({ patch }) => canonicalJson([...patch].sort((a, b) => a.id.localeCompare(b.id)))))
    && options.some(({ id }) => id === group.recommendation);
}

const samePatch = (item: RequirementItem | undefined, patch: RequirementPatch) =>
  "title" in patch ? item?.title === patch.title && item.check === patch.check && item.expected === patch.expected : item === undefined;

function usable(group: RequirementChoice, items: ReadonlyMap<string, RequirementItem>): boolean {
  const affected = new Set(group.affectedR);
  const added = new Set(group.alternatives.flatMap(({ patch }) => patch.filter(change => "title" in change).map(({ id }) => id)));
  if (!differentOptions(group) || !group.affectedR.every((id) => items.has(id) || added.has(id))) return false;
  return group.alternatives.every(({ patch }) => unique(patch.map(({ id }) => id))
    && patch.every((change) => affected.has(change.id) && ("title" in change || items.has(change.id)))
    && patch.some((change) => !samePatch(items.get(change.id), change)));
}

/** Группы затрагивают разные пункты. Складываем наименьшее число оставшихся пунктов по группам. */
function alwaysHasRequirements(groups: readonly RequirementChoice[], items: ReadonlyMap<string, RequirementItem>): boolean {
  const delta = ({ patch }: RequirementChoice["alternatives"][number]) => patch.reduce((sum, change) => {
    if (!("title" in change)) return sum - 1;
    return sum + Number(!items.has(change.id));
  }, 0);
  return groups.reduce((count, group) => count + Math.min(...group.alternatives.map(delta)), items.size) > 0;
}

export function parseProductChoices(source: string): Outcome {
  const section = blockOf(source);
  if (section === undefined) return { kind: "none" };
  if (section === null) return { kind: "invalid" };
  const choices = z.array(RequirementChoice).min(1).safeParse(readBlock(section));
  const parsed = parseRequirements(source);
  if (!choices.success || !parsed.ok) return { kind: "invalid" };
  const items = new Map(parsed.items.map((item) => [item.id, item]));
  const groups = choices.data;
  if (!unique(groups.flatMap(({ affectedR }) => affectedR)) || !groups.every((group) => usable(group, items))) return { kind: "invalid" };
  if (!alwaysHasRequirements(groups, items)) return { kind: "invalid" };
  return { kind: "choice", groups };
}

export function satisfiesPatches(source: string, patches: readonly RequirementPatch[]): boolean {
  const parsed = parseRequirements(source);
  if (!parsed.ok) return false;
  const items = new Map(parsed.items.map((item) => [item.id, item]));
  return patches.every((patch) => samePatch(items.get(patch.id), patch));
}
