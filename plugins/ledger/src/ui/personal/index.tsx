import { useState } from "react";
import type { Category, CategoryType } from "../../core/personal/categories.ts";
import type { OperationFilter, OperationKey, PersonalOperation } from "../../core/personal/contract.ts";
import type { SettableSphere } from "../../core/personal/label.ts";
import type { MonthSummary } from "../../core/personal/summary.ts";
import type { Rule, RuleBody } from "../../core/personal/rules.ts";
import { Tabs } from "../kit/tabs.tsx";
import { CategoriesTab } from "./categories.tsx";
import { OperationsTab } from "./operations.tsx";
import { RulesTab } from "./rules.tsx";
import { SummaryTab } from "./summary.tsx";
import "./personal.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type OperationsPage = {
  rows: readonly PersonalOperation[]; total: number; page: number; pages: number;
  accounts: readonly { id: string; title: string; region: "ES" | "RU" }[];
};
export type RuleView = Rule & { position: number };
export type RulePreview = { ruleId: string; count: number; token: string;
  byCategory: readonly { sphere: SettableSphere | null; category: string | null; count: number }[];
  /** Matching operations the rule does not reach (a transfer, a client's payment, a salary, a Ledger expense). */
  excluded?: readonly { reason: "transfer" | "client_payment" | "salary" | "expense"; count: number }[] };
export type LabelChange = { sphere?: SettableSphere; category?: string | null; reason?: string; clear?: true };
export type ExpenseDraft = { supplier: string; kind: "equipment" | "accountant" | "tax" | "ai_subscription" | "other"; basis: string };
export type ExpenseChoice = { projectId: string; expenseId: string; supplier: string; date: string; minor: string; currency: string };

export interface PersonalScreenProps {
  today: string;
  filter: OperationFilter;
  setFilter(filter: OperationFilter): void;
  operations: Data<OperationsPage>;
  categories: Data<readonly Category[]>;
  /** `broken`: stored rules that no longer pass the checks; they label nothing and may only be deleted. */
  rules: Data<{ rules: readonly RuleView[]; broken: readonly { id: string; text: string }[] }>;
  /** The month of the totals; the context bar above the section chooses it. */
  month: string;
  summary: Data<MonthSummary>;
  label(operations: readonly OperationKey[], change: LabelChange): Promise<number>;
  createRule(body: RuleBody): Promise<void>;
  updateRule(id: string, body: RuleBody): Promise<void>;
  reorderRules(order: readonly string[]): Promise<void>;
  deleteRule(id: string): Promise<void>;
  /** How many operations a change (`body`) or removal (`null`) of the rule relabels. */
  ruleImpact(id: string, body: RuleBody | null): Promise<number>;
  previewRule(id: string): Promise<RulePreview>;
  applyRule(id: string, token: string): Promise<number>;
  createCategory(name: string, type: CategoryType): Promise<void>;
  renameCategory(id: string, name: string): Promise<void>;
  hideCategory(id: string, hidden: boolean): Promise<void>;
  /** Present when the session may write expenses (the expenses right). */
  expenses?: {
    create(operation: PersonalOperation, draft: ExpenseDraft): Promise<void>;
    choices(operation: PersonalOperation): Promise<readonly ExpenseChoice[]>;
    link(operation: PersonalOperation, choice: ExpenseChoice): Promise<void>;
  };
}

const tabs = [
  { id: "operations", label: "Операции" }, { id: "summary", label: "Итоги" },
  { id: "rules", label: "Правила" }, { id: "categories", label: "Категории" },
] as const;
type Tab = (typeof tabs)[number]["id"];

/** «Личные финансы»: every operation of the owner's accounts with its sphere and category, rules and a month's totals. */
export function PersonalScreen(props: PersonalScreenProps) {
  const [tab, setTab] = useState<Tab>("operations");
  // «Создать правило из этой операции» opens the rules with a draft taken from the operation.
  const [draft, setDraft] = useState<Partial<RuleBody>>();
  return <section className="ledger-personal" aria-label="Личные финансы">
    <p className="ledger-personal-note">Операции всех счетов владельца. Испания и Россия считаются отдельно, каждая валюта
      сама по себе; переводы между своими счетами — не доход и не расход.</p>
    <Tabs label="Разделы личных финансов" tabs={tabs} active={tab} onChange={id => setTab(id as Tab)}>
      {tab === "operations" && <OperationsTab {...props} ruleFrom={body => { setDraft(body); setTab("rules"); }} />}
      {tab === "summary" && <SummaryTab {...props} />}
      {tab === "rules" && <RulesTab {...props} draft={draft} clearDraft={() => setDraft(undefined)} />}
      {tab === "categories" && <CategoriesTab {...props} />}
    </Tabs>
  </section>;
}
