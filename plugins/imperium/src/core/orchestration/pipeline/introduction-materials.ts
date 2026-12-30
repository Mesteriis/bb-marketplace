import { maskSecrets } from "../../context/sensitive/mask.ts";
import type { Inventory } from "../../domain/introduction.ts";
import { reviewMergeSubjects } from "../../storage/introduction-findings.ts";
import { readReviewMergePacket } from "../../storage/introduction-reports.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export const INLINE_PART_CHARS = 1_500;
export const inventoryFile = "docs/imperium/{run}/inventory.json";

/** Запас до лимита одного файла ветки в 1 000 000 знаков. */
const DOCUMENT_CHARS = 900_000;
const DOCUMENT_COUNT = 8;

export interface IntroductionDocument {
  readonly path: string;
  readonly text: string;
}

function documents<T>(path: string, rows: readonly T[], prefix: string, suffix: string): IntroductionDocument[] | undefined {
  const out: IntroductionDocument[] = [];
  let section: string[] = [];
  let size = prefix.length + suffix.length;
  const seal = () => {
    const name = out.length === 0 ? path : path.replace(/\.json$/, `-${out.length + 1}.json`);
    out.push({ path: name, text: prefix + section.join(",") + suffix });
    section = [];
    size = prefix.length + suffix.length;
  };
  for (const row of rows) {
    const item = JSON.stringify(row);
    if (item.length + prefix.length + suffix.length > DOCUMENT_CHARS) return undefined;
    if (size + item.length + (section.length === 0 ? 0 : 1) > DOCUMENT_CHARS) seal();
    if (out.length >= DOCUMENT_COUNT) return undefined;
    size += item.length + (section.length === 0 ? 0 : 1);
    section.push(item);
  }
  seal();
  return out.length <= DOCUMENT_COUNT ? out : undefined;
}

export function inventoryDocuments({ commit, dirty, files }: Inventory): IntroductionDocument[] | undefined {
  const header = JSON.stringify({ commit, dirty }).slice(0, -1) + ',"files":[';
  return documents(inventoryFile, files, header, "]}");
}

export function partDocuments(round: number, position: number, paths: readonly string[]): IntroductionDocument[] | undefined {
  return documents(`docs/imperium/{run}/part-${round}-${position}.json`, paths, '[', ']');
}

export function recheckDocuments(round: number, position: number, subjects: readonly unknown[]): IntroductionDocument[] | undefined {
  return documents(`docs/imperium/{run}/recheck-input-${round}-${position}.json`, subjects, '[', ']');
}


export function wishDocuments(wishes: readonly string[]): IntroductionDocument[] | undefined {
  return wishes.length === 0 ? [] : documents("docs/imperium/{run}/wishes.json",
    wishes.map((text, index) => ({ number: index + 1, text })), '[', ']');
}

export function reviewMergeDocuments(reader: SqlReader, runId: string, round: number, card: { task_id: string; round: number }): IntroductionDocument[] | undefined {
  const packet = readReviewMergePacket(reader, card.task_id, card.round, round);
  const subjects = reviewMergeSubjects(reader, runId, round, packet).map(({ id: _number, ...fields }, index) => {
    // Маскируем перед проверкой размера файла. Номер сопоставляется со снимком независимо от содержимого.
    const safe = JSON.parse(maskSecrets(JSON.stringify(fields)).text) as typeof fields;
    return { id: `n${index + 1}`, ...safe };
  });
  return documents(`docs/imperium/{run}/merge-input-${round}.json`, subjects, "[", "]");
}
