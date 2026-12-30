// Обнаруженный коммит донора (P8-05, `upstream_candidate`). Обнаружение только записывает кандидата: ни кода, ни
// базового коммита компонента оно не меняет, принятие — отдельное решение (decision.ts).
import type { EntityRef } from "../storage/hash-chain.ts";
import { appendEvent } from "../storage/journal.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { isCommit, journalEvent, readComponent, upstreamFail, upstreamOk, type UpstreamResult, type Write } from "./component.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

export interface DiscoveredCommit {
  readonly commitId: string;
  /** Тема коммита — чужой недоверенный текст: управляющие знаки убираются, длина ограничена. */
  readonly summary: string;
}

export interface Candidate {
  readonly id: string;
  readonly componentId: string;
  readonly commitId: string;
}

const SUMMARY_LIMIT = 200;
const plain = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, SUMMARY_LIMIT);

export function readCandidate(reader: SqlReader, id: string): Candidate | null {
  const row = reader.get<{ id: string; component_id: string; commit_id: string }>(
    "SELECT id, component_id, commit_id FROM upstream_candidate WHERE id = ?", [id],
  );
  return row === undefined ? null : { id: row.id, componentId: row.component_id, commitId: row.commit_id };
}

export function recordCandidates(
  tx: Tx, input: { readonly componentId: string; readonly commits: readonly DiscoveredCommit[] }, write: Write,
): UpstreamResult<{ added: EntityRef[] }> {
  const { componentId, commits } = input;
  if (readComponent(tx, componentId) === null) return upstreamFail("upstream_component_not_found");
  if (!commits.every((c) => isCommit(c.commitId))) return upstreamFail("upstream_invalid", "commitId");
  const added: EntityRef[] = [];
  for (const { commitId, summary } of commits) {
    const id = `${componentId}@${commitId}`;
    if (readCandidate(tx, id) !== null) continue;
    tx.run(
      "INSERT INTO upstream_candidate (id, component_id, commit_id, summary, discovered_at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, componentId, commitId, plain(cleanerOf(tx)?.text(summary) ?? summary), write.at, write.at, write.at, write.actor.id],
    );
    added.push({ type: "upstream_candidate", id, rev: 1 });
  }
  if (added.length > 0 && write.journal !== "command") {
    appendEvent(tx, journalEvent(write, write.journal, "upstream.candidate.discover", added, { component_id: componentId }));
  }
  return upstreamOk({ added });
}
