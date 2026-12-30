import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { WatchPorts } from "./watch.ts";

type Ports = Pick<WatchPorts, "nodeId" | "now" | "thread" | "uow"> & { stopped?: () => boolean };
type Candidate = { id: string; thread: string | null; state: ExecutionState; rev: number };

const CANDIDATES = `SELECT a.id, a.thread_id AS thread, a.execution_state AS state, a.rev
  FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id
  JOIN pipeline_run r ON r.campaign_id = c.campaign_id JOIN task t ON t.id = c.task_id
  WHERE a.node_id = ? AND COALESCE(a.thread_node_id, a.node_id) = a.node_id
    AND (r.state IN ('stopped', 'done') OR t.phase IN ('cancelled', 'archived'))
    AND a.execution_state IN ('queued', 'dispatching', 'running', 'awaiting_input', 'stop_requested', 'unknown', 'lost')
    AND NOT EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id
      AND (a.thread_id IS NULL OR d.state IN ('spawning', 'unknown')))
  ORDER BY a.id`;

const candidates = (reader: SqlReader, node: string) => reader.all<Candidate>(CANDIDATES, [node]);

async function absent(ports: Ports, candidate: Candidate): Promise<boolean> {
  if (candidate.thread === null) return true;
  return (await ports.thread(candidate.thread).catch(() => undefined))?.deleted === true;
}

/** Состояние меняем только после доказанного отсутствия работы и повторной проверки привязки в транзакции. */
export async function closeAbandonedAttempts(ports: Ports): Promise<void> {
  const prior = ports.uow.read((reader) => candidates(reader, ports.nodeId));
  const dead = new Map<string, Candidate>();
  for (const candidate of prior) {
    if (ports.stopped?.()) return;
    if (await absent(ports, candidate)) dead.set(candidate.id, candidate);
  }
  if (dead.size === 0 || ports.stopped?.()) return;
  const done = ports.uow.run((tx) => {
    for (const current of candidates(tx, ports.nodeId)) {
      const was = dead.get(current.id);
      if (was?.rev !== current.rev || was.thread !== current.thread) continue;
      const to = current.state === "queued" ? "superseded" : "stopped";
      if (!transitionAttempt(current.state, to).ok) continue;
      tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: current.id }, rev: current.rev,
        set: { execution_state: to, updated_at: ports.now() } });
    }
  });
  if (!done.ok) throw new Error(done.error.code);
}
