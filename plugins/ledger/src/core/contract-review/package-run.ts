// The queue of quick-action packages and what it keeps: a run (the owner's form over one assessment, the deadlines Ledger
// computed, the drafting agent's and the reviewer's requests), the package versions it produced and the reviewer's
// verdicts. A repeat with the same inputs returns the run already there; a run that ended in error may be repeated.
import { z } from "zod";
import { actionLabels, type ActionKind } from "./actions.ts";
import { agentRequest, reviewVerdict } from "./contract.ts";
import { actionForm, packageBody, packageItems } from "./package.ts";

const at = z.iso.datetime();
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u);
const day = z.iso.date();

export const actionDeadlinesSchema = z.strictObject({
  lastSendDay: day.nullable(), earliestDate: day.nullable(), compliant: z.boolean().nullable(), notes: z.string().max(300).array().max(10),
});

/** queued → preparing (the drafting agent) → reviewing (the reviewer) → done; or an honest stop. */
export const packageRunStatus = z.enum(["queued", "preparing", "reviewing", "done", "failed", "expired", "model_unavailable", "not_configured"]);
export type PackageRunStatus = z.output<typeof packageRunStatus>;
export const packageRun = z.strictObject({
  id: z.uuidv4(), contractId: id, assessmentId: z.uuidv4(),
  /** The inputs' fingerprint (assessment, form, the accepted edits): the same again returns this run. */
  key: z.hash("sha256"),
  form: actionForm, deadlines: actionDeadlinesSchema, status: packageRunStatus,
  queuedAt: at, startedAt: at.nullable(), finishedAt: at.nullable(),
  drafter: agentRequest.nullable(), reviewer: agentRequest.nullable(),
  packageId: z.uuidv4().nullable(),
  rejected: z.strictObject({ kind: z.literal("references"), index: z.int().nonnegative(), reason: z.string().max(60) }).array().max(50),
  notes: z.string().max(300).array().max(20),
  reviewMissing: z.boolean(),
  /** The one push «≤ 7 дней до последнего дня отправки» was sent (or tried) at this moment. */
  pushedAt: at.nullable(),
});
export type PackageRun = z.output<typeof packageRun>;

export const storedPackage = z.strictObject({
  id: z.uuidv4(), runId: z.uuidv4(), contractId: id, assessmentId: z.uuidv4(), kind: actionForm.shape.kind,
  /** Per contract and action, from 1. */
  version: z.int().positive(), createdAt: at, model: z.string(), form: actionForm, deadlines: actionDeadlinesSchema, body: packageBody,
  /** The final invoice's draft of a termination (never issued, never numbered); null — none was made, with the reason. */
  invoiceDraft: z.strictObject({ invoiceId: z.string().nullable(), note: z.string().max(300) }).nullable(),
});
export type StoredPackage = z.output<typeof storedPackage>;
export const packageVerdict = z.strictObject({ itemId: z.enum(packageItems), verdict: reviewVerdict, note: z.string() });
export type PackageVerdict = z.output<typeof packageVerdict>;

/** As the owner reads a run: в очереди / готовится / готов / проверен / ошибка. */
export type PackageState = "queued" | "preparing" | "ready" | "reviewed" | "error";
export const packageStateLabels: Record<PackageState, string> = {
  queued: "В очереди", preparing: "Готовится", ready: "Готов", reviewed: "Проверен", error: "Ошибка" };
export function packageState(run: Pick<PackageRun, "status" | "reviewMissing" | "packageId">): PackageState {
  if (run.status === "queued") return "queued";
  if (run.status === "preparing") return "preparing";
  if (run.status === "reviewing") return "ready";
  if (run.status === "done") return run.reviewMissing ? "ready" : "reviewed";
  return "error";
}

/** The file name of a package's export. */
export const packageFileName = (kind: ActionKind, contractId: string, version: number, extension: string) =>
  `${({ terminate: "termination", renew: "renewal", opt_out: "opt-out", amend: "amendment" } as const)[kind]}-${contractId}-v${version}.${extension}`;
export const packageTitle = (kind: ActionKind) => `Комплект: ${actionLabels[kind].toLowerCase()}`;

const byContract = z.strictObject({ contractId: id });
const file = z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.string() });
export const packageRunView = packageRun.omit({ drafter: true, reviewer: true, key: true }).extend({
  state: z.enum(["queued", "preparing", "ready", "reviewed", "error"]), stateLabel: z.string(), title: z.string() });
export type PackageRunView = z.output<typeof packageRunView>;
export const packageView = storedPackage.extend({ verdicts: packageVerdict.array(), reviewModel: z.string().nullable() });
export type PackageView = z.output<typeof packageView>;
export const actionGround = z.strictObject({ kind: actionForm.shape.ground.unwrap(), label: z.string() });
export const actionReminder = z.strictObject({ contractId: id, clientId: id, clientName: z.string(), reference: z.string(), runId: z.uuidv4(), kind: actionForm.shape.kind,
  label: z.string(), lastSendDay: day, daysLeft: z.int().nonnegative(), state: packageRunView.shape.state });
export type ActionReminder = z.output<typeof actionReminder>;

export const contractActionRpcSchemas = {
  /** The packages of a contract, newest first, each with its latest version and the reviewer's verdicts. */
  "contractActions.view": { input: byContract, output: z.strictObject({ items: z.strictObject({ run: packageRunView, package: packageView.nullable() }).array() }) },
  /** The form's deadlines computed by code for today, and the grounds the contract gives the owner. */
  "contractActions.preview": {
    input: byContract.extend({ assessmentId: z.uuidv4(), form: actionForm }),
    output: z.strictObject({ deadlines: actionDeadlinesSchema, grounds: actionGround.array() }),
  },
  /** «Подготовить комплект»: the same inputs again return the run already there. */
  "contractActions.start": { input: byContract.extend({ assessmentId: z.uuidv4(), form: actionForm }), output: z.strictObject({ run: packageRunView, created: z.boolean() }) },
  /** A package as files: the document (DOCX, PDF) or the whole package (ZIP). Nothing is sent. */
  "contractActions.export": { input: byContract.extend({ packageId: z.uuidv4(), format: z.enum(["docx", "pdf", "zip"]) }), output: file },
  /** «Обзор»: the deadlines of packages still ahead. */
  "contractActions.pending": { input: z.strictObject({}), output: z.strictObject({ items: actionReminder.array() }) },
} as const;
