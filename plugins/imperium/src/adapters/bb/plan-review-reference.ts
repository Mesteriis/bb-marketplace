import type { DriverCommand, Machine } from "../../core/orchestration/pipeline/driver.ts";
import { planDataCleaner, planReviewMaterial } from "../../core/orchestration/pipeline/plan-review-brief.ts";
import type { RepoRefusal } from "../../core/ports/repo-refusal.ts";
import type { RequestBranchPort } from "../../core/ports/request-branch.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

export function preparePlanReviewReference(uow: UnitOfWork, branch: Pick<RequestBranchPort, "put">,
  machineOf: (projectId: string) => Promise<Machine | RepoRefusal | undefined>, stopping: () => boolean) {
  const clean = planDataCleaner(uow);

  return async ({ campaign, task }: DriverCommand["scope"], stopped: () => boolean = stopping): Promise<string | undefined> => {
    if (!task) return;
    const material = uow.read(reader => planReviewMaterial(reader, task, clean));
    if (!material?.files.length || material.runId !== campaign) return;
    const machine = await machineOf(material.projectId);
    if (!machine) return "machine_unavailable";
    if ("refused" in machine) return machine.refused;
    const target = { hostId: machine.hostId, repository: machine.repository, request: campaign };
    for (const file of material.files) {
      if (stopped() || stopping()) return "pipeline_unloaded";
      const stored = await branch.put(target, file.path, file.text, "Справка ревью плана", null);
      if (!stored.ok) return stored.error.originalDetail ?? stored.error.code;
    }
  };
}
