// Recording a filing of 303 or 349 through its preview, as the owner does it on «Налоги Испании» (review 3 of the K1
// audit): the day on the form, then the owner's word on every document of that day (or after the quarter, without one).
import { randomUUID } from "node:crypto";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import type { settlementStand } from "./fixture.ts";

type Call = (method: string, input?: object) => Promise<any>;
type Stand = Awaited<ReturnType<typeof settlementStand>>;


export async function recordFiling(call: Call, model: "303" | "349", year: number, quarter: number, filedOn: string | null,
  choose: "in" | "out" | ((key: string) => "in" | "out") = "in") {
  const preview = await call("spainTax.previewFiling", { model, year, quarter, filedOn });
  const choices = Object.fromEntries(preview.choose.map((row: { key: string }) => [row.key, typeof choose === "function" ? choose(row.key) : choose]));
  await call("spainTax.recordFiling", { model, year, quarter, filedOn, choices, confirmation: preview.token });
  return preview;
}

/** The day a quarter's filing can carry: the document's date when it is after the quarter, otherwise none (not recorded). */
export function filingDay(year: number, quarter: number, documentOn: string | null) {
  const end = new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
  return documentOn !== null && documentOn > end ? documentOn : undefined;
}

export async function rectify(stand: Stand, id: string, on: string, minor: string) {
  const input = { id: id.slice("manual:".length), on, reason: "Скидка", lines: [{ index: 0, minor }] };
  return stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
}

export function port(stand: Stand) {
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  const client = { kind: "client", id: "client", name: "Синтетический клиент" };
  const registry = { list: () => ({ items: [contract, client], next: null }) } as never;
  return issuedBilling(openBillingStore(db), registry, { id: "owner", role: "owner" } as never, { contractId: "deal", billingProjectId: "proj" } as never, db);
}

export const figures = async (stand: Stand, year: number, quarter: number) => {
  const view = await stand.call("spainTax.quarter", { year, quarter });
  // 303: the sales it counts (a row of 349 only is not in it).
  const sales = view.rows.filter((row: any) => row.kind === "sale" && row.form !== "349");
  return { base: sales.reduce((sum: bigint, row: any) => sum + BigInt(row.baseMinor), 0n), quota: sales.reduce((sum: bigint, row: any) => sum + BigInt(row.outputMinor), 0n),
    s349: view.form349.rows.map((row: any) => row.baseMinor), r349: (view.form349.rectifications ?? []).map((row: any) => [row.declaredMinor, row.correctedMinor]), issues: view.issues as string[] };
};
