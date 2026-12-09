// The sphere and category of one operation: a confirmed transfer, then the owner, then a rule, then a ZenMoney tag hint,
// then the defaults. Small slice 16.2: «обмен» outranks a confirmed transfer — both count nowhere, the exchange shows
// apart. The owner's «обмен» outranks a transfer of any author; a rule's only one the sync confirmed in two currencies
// (probe 1: a text rule is wider than the owner's decision, a transfer the owner confirmed stays one; review of 16.2: a
// transfer in one currency stays one). Any other label stays below it.
import { z } from "zod";
import { categoryId } from "./categories.ts";

/** `exchange` — a currency exchange with the owner's own money (roubles to a friend, euros back in cash or by transfer):
 * neither income nor spending, like «не учитывать», but shown as an exchange. */
export const sphere = z.enum(["personal", "business", "employment", "transfer", "excluded", "exchange"]);
export type Sphere = z.output<typeof sphere>;
/** What the owner or a rule may set: a transfer follows from the confirmed pairs only. */
export const settableSphere = z.enum(["personal", "business", "employment", "excluded", "exchange"]);
/** Spheres that count nowhere: not income, spending, budget, mandatory payments or taxes. */
export const neutralSpheres: ReadonlySet<string> = new Set(["transfer", "excluded", "exchange"]);
export type SettableSphere = z.output<typeof settableSphere>;
export const reasonText = z.string().trim().min(1).max(200);

/** The owner's explicit fields; an absent field leaves the rule and the default in force, `category: null` is «Без категории». */
export const ownerLabel = z.strictObject({
  sphere: settableSphere.optional(), category: categoryId.nullable().optional(), reason: reasonText.optional(),
});
export type OwnerLabel = z.output<typeof ownerLabel>;
export type RuleLabel = { sphere: SettableSphere | null; category: string | null; ruleId: string; reason?: string | null };
export type LabelSource = "transfer" | "owner" | "exchange" | "rule" | "zenmoney" | "default";
export type EffectiveLabel = { sphere: Sphere; category: string | null; reason: string | null; source: LabelSource };

export function effectiveLabel(input: {
  minor: string; purpose: "personal" | "business" | "employment";
  transfer: boolean; clientPayment: boolean; salary: boolean;
  owner: OwnerLabel | null; rule: RuleLabel | null;
  /** The confirmed transfer was confirmed or linked by the owner, not by the sync: a rule's «обмен» does not reach it. */
  transferByOwner?: boolean;
  /** The confirmed transfer's sides are in two currencies: only then a rule's «обмен» reaches one the sync confirmed (review
   * of 16.2, item 1 — a rule on euro credits must not make an exchange of a transfer EUR → EUR). */
  transferMixed?: boolean;
  /** The category a ZenMoney tag suggests; below the rules, above the defaults. */
  hint?: string | null;
  /** «Pago de impuestos» on a Spanish account: by default a tax of the autónomo, whatever account paid it. */
  taxPayment?: boolean;
  /** Linked to a Ledger expense («Потрачено»): what the reconciliation decided, as a client's payment or a payslip. */
  expense?: boolean;
  /** An operation of an exchange deal (small slice 18): «Обмен валюты» unless the owner set its sphere. */
  exchange?: boolean;
}): EffectiveLabel {
  if (input.transfer) {
    const byOwner = input.owner?.sphere === "exchange";
    const byRule = input.owner?.sphere === undefined && input.rule?.sphere === "exchange" && !input.transferByOwner && input.transferMixed === true;
    return byOwner || byRule ? effectiveLabel({ ...input, transfer: false })
      : { sphere: "transfer", category: null, reason: null, source: "transfer" };
  }
  const incoming = !input.minor.startsWith("-") && input.minor !== "0";
  const fallback: { sphere: SettableSphere; category: string | null } = incoming && input.clientPayment
    ? { sphere: "business", category: "income-clients" }
    : incoming && input.salary ? { sphere: "employment", category: "income-salary" }
      : !incoming && input.taxPayment ? { sphere: "business", category: "taxes" }
      : { sphere: input.purpose === "business" ? "business" : "personal", category: null };
  // Reconciliations outrank the rules' spheres: a client's payment, a payslip's salary, a Ledger expense keep their sphere
  // against any rule («Обмен валюты» included). A rule's category and a ZenMoney hint still label them, as before F1.
  const strong = (incoming && (input.clientPayment || input.salary)) || Boolean(input.expense);
  const owner = input.owner;
  const rule = !strong || !input.rule ? input.rule : input.rule.category !== null ? { ...input.rule, sphere: null } : null;
  const hint = input.hint;
  const sphere = owner?.sphere ?? rule?.sphere ?? fallback.sphere;
  const category = owner && owner.category !== undefined ? owner.category
    : rule?.category ?? (rule?.sphere ? null : hint ?? fallback.category);
  const source: LabelSource = owner && (owner.sphere !== undefined || owner.category !== undefined) ? "owner"
    : rule ? "rule" : hint ? "zenmoney" : "default";
  // The reason comes from whoever set «Не учитывать»: the owner's own, or the rule's.
  const reason = sphere !== "excluded" ? null : owner?.sphere === "excluded" ? owner.reason ?? null : rule?.reason ?? null;
  // A deal's operation is an exchange (a statement's credit closing an expected one, whatever a rule or a ZenMoney hint
  // said of it). Above it (review of small slice 18, item 5): a confirmed transfer (returned first), the owner's own
  // sphere, and the reconciliations — a client's payment, a payslip's salary, a Ledger expense; a label already «обмен»
  // stays as it was.
  if (input.exchange && owner?.sphere === undefined && !strong && sphere !== "exchange") return { sphere: "exchange", category: null, reason: null, source: "exchange" };
  return { sphere, category, reason, source };
}
