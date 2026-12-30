import type { PerformancePlan } from "../../domain/quality-performance.ts";
import { metaSet } from "../dispatch/meta-marks.ts";
import { performancePlanKey } from "../../storage/pipeline-performance-plan.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { DriverPorts } from "./driver.ts";
import { readRun } from "./store.ts";

export interface PerformanceControl {
  readonly stopped: () => boolean;
  readonly plan: (plan: PerformancePlan | null) => void;
}

export function performanceControl(ports: DriverPorts, runId: string, valid: (reader: SqlReader) => boolean): PerformanceControl {
  let cancelled = false;
  function stopped(): boolean {
    cancelled ||= ports.stopped() || ports.uow.read(reader => readRun(reader, runId)?.state !== "running" || !valid(reader));
    return cancelled;
  }
  return {
    stopped,
    plan: (plan) => {
      if (!stopped()) ports.uow.run(tx => metaSet(tx, performancePlanKey(runId), JSON.stringify(plan), ports.now(), "pipeline"));
    },
  };
}
