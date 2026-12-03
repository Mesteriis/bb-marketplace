// Categories of the owner's operations: a fixed starting set the owner may rename or hide, and the owner's own ones.
import { z } from "zod";

export const categoryType = z.enum(["expense", "income"]);
export type CategoryType = z.output<typeof categoryType>;
export const categoryName = z.string().trim().min(1).max(60);
export const categoryId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);

export const builtinCategories = [
  ["groceries", "Продукты"], ["cafe", "Кафе и рестораны"], ["transport", "Транспорт"], ["car", "Авто"],
  ["housing", "Жильё и коммунальные"], ["telecom", "Связь и интернет"], ["subscriptions", "Подписки и сервисы"],
  ["health", "Здоровье"], ["clothing", "Одежда и обувь"], ["home", "Дом и техника"], ["travel", "Путешествия"],
  ["entertainment", "Развлечения"], ["education", "Образование"], ["gifts", "Подарки и помощь"],
  ["taxes", "Налоги и сборы"], ["social-security", "Соцстрах"], ["bank-fees", "Банк и комиссии"], ["cash", "Наличные"],
  ["business-costs", "Бизнес-расходы"], ["other", "Прочее"],
].map(([id, name]) => ({ id, name, type: "expense" as CategoryType })).concat([
  ["income-salary", "Зарплата"], ["income-clients", "Оплаты клиентов"], ["income-reimbursements", "Возмещения и компенсации"],
  ["income-cashback", "Кешбэк и проценты"], ["income-refunds", "Возвраты"], ["income-other", "Прочие доходы"],
].map(([id, name]) => ({ id, name, type: "income" as CategoryType })));

export const categoryView = z.strictObject({
  id: categoryId, name: categoryName, type: categoryType, hidden: z.boolean(), builtin: z.boolean(),
});
export type Category = z.output<typeof categoryView>;

/** What the database keeps: a builtin's new name or hidden flag, or the owner's own category whole. */
export const storedCategory = z.strictObject({
  id: categoryId, name: categoryName.optional(), type: categoryType.optional(), hidden: z.boolean(),
});
export type StoredCategory = z.output<typeof storedCategory>;

export function categoryList(stored: readonly StoredCategory[]): Category[] {
  const changes = new Map(stored.map(row => [row.id, row]));
  const builtin = builtinCategories.map(row => {
    const change = changes.get(row.id);
    return { ...row, name: change?.name ?? row.name, hidden: change?.hidden ?? false, builtin: true };
  });
  const known = new Set(builtin.map(row => row.id));
  const own = stored.filter(row => !known.has(row.id) && row.name && row.type)
    .map(row => ({ id: row.id, name: row.name!, type: row.type!, hidden: row.hidden, builtin: false }));
  return [...builtin, ...own];
}

/** A debit never stands in an income category; a credit in an expense category is a refund that lowers it. */
export const signAllows = (type: CategoryType, minor: string) => type === "expense" || !minor.startsWith("-");
