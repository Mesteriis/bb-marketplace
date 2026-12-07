// A contract assessed and reviewed on the fake host (the ground the actions stand on), the push-notifications plugin
// stubbed, and the helpers to wait for an action's thread and read its requestId. Training contracts only.
import type { TestContext } from "node:test";
import { reviewProfile, until } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, servicesText } from "../contract-review/fixtures.ts";
import { honestPackage } from "./fixtures.ts";

/** A contract assessed and reviewed: the ground the actions stand on. */
export async function assessed(t: TestContext, now?: string) {
  const profile = await reviewProfile(t, now ? { now } : {});
  const pushes: { title: string; body: string }[] = [];
  profile.harness.inspection.sdk.stub("plugins.callRpc", ((args: any) => {
    if (args.pluginId !== "push-notifications") throw new Error(`unexpected ${args.pluginId}`);
    pushes.push(args.input);
    return { ok: true, channels: ["web"] };
  }) as never);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  await profile.thread(1);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id);
  await profile.thread(2);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id);
  const view = await profile.call("contractReview.view", { contractId: "c1" });
  /** The n-th thread (1-based) is bound to its action run. */
  const actionThread = (n: number) => until(() => profile.spawned.length >= n && profile.db.prepare(
    `SELECT 1 FROM ledger_contract_action_runs WHERE instr(body, ?) > 0`).get(`"threadId":"${profile.spawned[n - 1].id}"`) !== undefined, `тред ${n}`);
  const actionRequest = (thread: number) => profile.spawned[thread].args.pluginMetadata.contractAction.requestId as string;
  /** A package queued for the form, drafted and reviewed (no verdicts): its run id. */
  async function packaged(form: object) {
    const drafter = profile.spawned.length + 1;
    const started = await profile.call("contractActions.start", { contractId: "c1", assessmentId: view.assessment.id, form });
    await actionThread(drafter);
    await profile.tool("ledger_contract_package", honestPackage(actionRequest(drafter - 1)), profile.spawned[drafter - 1].id);
    await actionThread(drafter + 1);
    await profile.tool("ledger_contract_package_review", { requestId: actionRequest(drafter), verdicts: [] }, profile.spawned[drafter].id);
    return started.run.id as string;
  }
  return { ...profile, assessmentId: view.assessment.id as string, pushes, actionThread, actionRequest, packaged };
}

