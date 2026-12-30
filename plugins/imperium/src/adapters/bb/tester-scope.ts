import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
// hot1 (T1575): `pass` тестировщика, изменившего не только тесты, отклоняется в том же ходе — пока он может откатить лишнее
// или вынести `fail`. Сверяется рабочая копия его треда с вершиной проверяемой карточки. Сверка не удалась — вердикт не
// принимается: его повторяют.
import { outsideTests, type CopyChange } from "../../core/domain/test-files.ts";
import { verifierWrites } from "../../core/orchestration/pipeline/verifier-writes.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { createRequestBranch } from "./request-branch.ts";

interface Checked {
  readonly campaign: string;
  readonly project: string;
  readonly head: string;
  readonly role: string | null;
}

/** Проверяющая работа тестировщика, идущая в этом треде, и вершина того, что он проверяет. */
const testing = (context: TransportsContext, threadId: string): Checked | undefined => context.storage.uow.read((reader) => {
  const found = reader.get<Checked>(
    `SELECT c.campaign_id AS campaign, t.project_id AS project, s.head_commit AS head, c.role FROM execution_attempt a
       JOIN pipeline_card c ON c.task_id = a.task_id AND c.kind = 'verify'
       JOIN pipeline_card s ON s.task_id = c.subject_task_id AND s.head_commit IS NOT NULL
       JOIN task t ON t.id = c.task_id
      WHERE a.thread_id = ?`, [threadId],
  );
  return found !== undefined && verifierWrites(reader, found.role) ? found : undefined;
});

/** Лишнее в копии тестировщика против вершины `head`; `unread` — копию прочитать не удалось, и судить о ней нечем. */
export type Intrusion = { readonly head: string; readonly outside: readonly CopyChange[] } | "unread";

/** `undefined` — замечаний нет. Непрочитанная копия — не «лишнего нет». */
export async function testerIntrusion(context: TransportsContext, threadId: string): Promise<Intrusion | undefined> {
  const checked = testing(context, threadId);
  if (checked === undefined) return undefined;
  const changed = await copyChanges(context, threadId, checked);
  if (changed === undefined) return "unread";
  const outside = outsideTests(changed);
  return outside.length === 0 ? undefined : { head: checked.head, outside };
}

async function copyChanges(context: TransportsContext, threadId: string, checked: Checked): Promise<readonly CopyChange[] | undefined> {
  const binding = context.storage.uow.read(reader => activeRequestBinding(reader, checked.campaign, checked.project, context.nodeId));
  const machine = await projectMachine(context.bb, () => binding?.bb_project_id)(checked.project);
  if (machine === undefined || "refused" in machine) return undefined;
  const branch = createRequestBranch(context.bb);
  const workspace = await branch.workspaceOf(threadId);
  if (!workspace.ok) return undefined;
  const target = { hostId: machine.hostId, repository: machine.repository, request: checked.campaign };
  const changed = await branch.changes(target, workspace.value.path, checked.head);
  return changed.ok ? changed.value : undefined;
}
