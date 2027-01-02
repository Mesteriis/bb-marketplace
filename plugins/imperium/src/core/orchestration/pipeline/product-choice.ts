import { z } from "zod";
import { RequirementChoice, type RequirementPatch } from "../../domain/requirement-choice.ts";
import type { RequirementItem } from "../../domain/pipeline-requirements.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { markdown, parseRequirements } from "./requirements.ts";

export { selectedPatches } from "../../domain/requirement-choice.ts";

const TITLE = /^##\s+Существенный выбор(?:\s+#+)?$/;
const REQUIREMENTS = /^##\s+Требования(?:\s+#+)?$/;
const SECTION = /^##\s/;
const JSON_BLOCK = /^[ \t]*```json[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*$/gmu;
type Outcome = { kind: "none" } | { kind: "invalid"; detail: string } | { kind: "choice"; groups: RequirementChoice[] };

function blockOf(source: string): string | null | undefined {
  const lines = [...markdown(source)];
  const titles = lines.filter(({ line, heading }) => heading && TITLE.test(line));
  if (titles.length === 0) return undefined;
  const start = lines.indexOf(titles[0]!);
  if (titles.length > 1 || !lines.slice(0, start).some(({ line, heading }) => heading && REQUIREMENTS.test(line))) return null;
  const next = lines.findIndex(({ line, heading }, i) => i > start && heading && SECTION.test(line));
  return lines.slice(start + 1, next < 0 ? undefined : next).map(({ line }) => line).join("\n");
}

function readBlock(section: string): { value: unknown } | { fault: string } {
  // Пояснение рядом с блоком безвредно, лишний блок — нет: неясно, какой из них выбор.
  const blocks = [...section.matchAll(JSON_BLOCK)];
  if (blocks.length !== 1) return { fault: `нужен ровно один блок json, найдено ${blocks.length}` };
  try { return { value: JSON.parse(blocks[0]![1]!) }; }
  catch (error) { return { fault: `блок json не разбирается: ${(error as Error).message.slice(0, 200)}` }; }
}

type Issue = z.core.$ZodIssue;
const at = (path: readonly PropertyKey[]) => path.map((one) => typeof one === "number" ? `[${one + 1}]` : `.${String(one)}`).join("").replace(/^\./, "");
function issueText(issue: Issue, path: readonly PropertyKey[] = []): string[] {
  const full = [...path, ...issue.path];
  // У поправки два вида. Разбираем ошибку первого, полного: удаление — только id и kind.
  if (issue.code === "invalid_union") return (issue.errors[0] ?? []).flatMap((one) => issueText(one as Issue, full));
  const why = issue.code === "too_big" ? `больше ${String(issue.maximum)}` : issue.code === "too_small" ? "пусто или слишком мало"
    : issue.code === "unrecognized_keys" ? `лишние поля ${issue.keys.join(", ")}` : issue.code === "invalid_value" ? `допустимо ${issue.values.join(", ")}`
    : issue.code === "invalid_type" ? `нужно ${issue.expected}` : issue.message;
  return [`${at(full) || "массив"} — ${why}`];
}

const norm = (value: string) => value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
const unique = (values: readonly string[]) => new Set(values).size === values.length;

function optionsFault({ alternatives: options, recommendation }: RequirementChoice): string | undefined {
  if (!unique(options.map(({ id }) => id))) return "id вариантов повторяются";
  if (!unique(options.map(({ label }) => norm(label)))) return "названия вариантов повторяются";
  if (!unique(options.map(({ consequence }) => norm(consequence)))) return "последствия вариантов одинаковы";
  if (!unique(options.map(({ patch }) => canonicalJson([...patch].sort((a, b) => a.id.localeCompare(b.id)))))) return "поправки вариантов одинаковы";
  return options.some(({ id }) => id === recommendation) ? undefined : `recommendation «${recommendation}» не совпадает ни с одним id варианта`;
}

const samePatch = (item: RequirementItem | undefined, patch: RequirementPatch) =>
  "title" in patch ? item?.title === patch.title && item.check === patch.check && item.expected === patch.expected
    && (patch.level === undefined || item.level === patch.level) : item === undefined;

function groupFault(group: RequirementChoice, items: ReadonlyMap<string, RequirementItem>): string | undefined {
  const affected = new Set(group.affectedR);
  const added = new Set(group.alternatives.flatMap(({ patch }) => patch.filter(change => "title" in change).map(({ id }) => id)));
  const wrong = optionsFault(group);
  if (wrong) return wrong;
  const unknown = group.affectedR.filter((id) => !items.has(id) && !added.has(id));
  if (unknown.length) return `affectedR называет ${unknown.join(", ")}: нет ни в требованиях, ни в поправках`;
  for (const { id, patch } of group.alternatives) {
    if (!unique(patch.map((change) => change.id))) return `вариант ${id}: номер в patch повторяется`;
    const outside = patch.filter((change) => !affected.has(change.id));
    if (outside.length) return `вариант ${id}: ${outside.map((change) => change.id).join(", ")} нет в affectedR`;
    const absent = patch.filter((change) => !("title" in change) && !items.has(change.id));
    if (absent.length) return `вариант ${id}: удаляет ${absent.map((change) => change.id).join(", ")}, которых нет в требованиях`;
    if (!patch.some((change) => !samePatch(items.get(change.id), change))) return `вариант ${id}: поправки ничего не меняют в требованиях`;
  }
  return undefined;
}

/** Группы затрагивают разные пункты. Складываем наименьшее число оставшихся пунктов по группам. */
function alwaysHasRequirements(groups: readonly RequirementChoice[], items: ReadonlyMap<string, RequirementItem>): boolean {
  const delta = ({ patch }: RequirementChoice["alternatives"][number]) => patch.reduce((sum, change) => {
    if (!("title" in change)) return sum - 1;
    return sum + Number(!items.has(change.id));
  }, 0);
  return groups.reduce((count, group) => count + Math.min(...group.alternatives.map(delta)), items.size) > 0;
}

const invalid = (detail: string): Outcome => ({ kind: "invalid", detail });

export function parseProductChoices(source: string): Outcome {
  const section = blockOf(source);
  if (section === undefined) return { kind: "none" };
  if (section === null) return invalid("раздел должен быть один и стоять после «## Требования»");
  const block = readBlock(section);
  if ("fault" in block) return invalid(block.fault);
  const choices = z.array(RequirementChoice).min(1).safeParse(block.value);
  if (!choices.success) return invalid(choices.error.issues.flatMap((issue) => issueText(issue)).slice(0, 5).join("; "));
  const parsed = parseRequirements(source);
  if (!parsed.ok) return invalid("сами требования не разобраны");
  const items = new Map(parsed.items.map((item) => [item.id, item]));
  const groups = choices.data;
  if (!unique(groups.flatMap(({ affectedR }) => affectedR))) return invalid("одно требование названо в affectedR дважды");
  for (const [index, group] of groups.entries()) {
    const fault = groupFault(group, items);
    if (fault) return invalid(groups.length === 1 ? fault : `[${index + 1}]: ${fault}`);
  }
  if (!alwaysHasRequirements(groups, items)) return invalid("вариант оставляет заявку без требований");
  return { kind: "choice", groups };
}

export function satisfiesPatches(source: string, patches: readonly RequirementPatch[]): boolean {
  const parsed = parseRequirements(source);
  if (!parsed.ok) return false;
  const items = new Map(parsed.items.map((item) => [item.id, item]));
  return patches.every((patch) => samePatch(items.get(patch.id), patch));
}
