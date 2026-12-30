import type { ReadTesterSubject, ReadTestRequirements } from "../../ports/test-requirements.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { readCard, readRun, readVersion } from "./store.ts";
import type { WorkStage } from "./types.ts";

/** Роль проверяющего берётся из шага закреплённой версии. */
export function testerStep(stage: WorkStage, step: number | null): boolean {
  const verify = step === null ? undefined : stage.verify[step];
  return verify?.kind === "agent" && verify.role === "imperium-tester";
}

export function testerSubject(read?: ReadTestRequirements<SqlReader>): ReadTesterSubject<SqlReader> {
  return (reader, verifyTaskId, subjectTaskId) => {
    const work = readCard(reader, verifyTaskId);
    const subject = readCard(reader, subjectTaskId);
    if (work?.kind !== "verify" || work.subject_task_id !== subjectTaskId || subject === undefined || work.round !== subject.round) return undefined;
    const run = readRun(reader, work.campaign_id);
    const version = run?.version == null ? undefined : readVersion(reader, run.pipeline_id, run.version);
    const stage = version?.stages.find(({ key }) => key === work.stage_key);
    if (stage === undefined || stage.kind === "owner" || !testerStep(stage, work.step)) return undefined;
    return {
      runId: subject.campaign_id, round: subject.round, head: subject.head_commit, commands: subject.commands ?? [],
      requirements: read?.(reader, subjectTaskId),
    };
  };
}
