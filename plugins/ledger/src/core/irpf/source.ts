// K2b, check 1, finding 3: where the IRPF of model 130 and model 100 comes from, one quiet line on the screen.
export type IrpfSource = { source: "books" | "calculation"; sourceReason: "accrual" | "closed" | "outside" | null };

const reasons = {
  accrual: "год по начислению — книги IRPF при начислении не сверяются",
  closed: "год закрыт — цифры закрытия",
  outside: "книги этот год не считают",
} as const;

export const sourceLine = (view: IrpfSource) => view.source === "books" ? "Источник: книги учёта"
  : `Источник: прежний расчёт — ${reasons[view.sourceReason ?? "outside"]}`;
