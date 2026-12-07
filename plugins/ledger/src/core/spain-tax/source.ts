// K2b, stage 2: where 303 of a quarter comes from, one quiet line on «Налоги Испании».
import type { VatQuarterView } from "./contract.ts";

const rowReasons = { hint: "режим по подсказке", foreign_currency: "без суммы в EUR", apart: "только 349 или поданная ранее 303" } as const;
const partReasons = { form349_placement: "349 по размещению своих подач", monthly349: "предупреждение о помесячной 349", held: "удержанное списками" } as const;

export function vatSourceLine(view: Pick<VatQuarterView, "source" | "sourceReason" | "calculationRows" | "calculationParts" | "unconfirmed">) {
  // A provisional 303 (in the AEAT archive, the filing not recorded) is not said to be filed (small slice 7).
  if (view.source !== "books" && view.unconfirmed?.includes("303")) return "Источник: прежний расчёт — предварительный состав по архиву AEAT, подача не подтверждена";
  if (view.source !== "books") return view.sourceReason === "filed" ? "Источник: прежний расчёт — 303 подана, цифры по составу подачи"
    : "Источник: прежний расчёт — книги учёта не подключены";
  const counts = new Map<string, number>();
  for (const row of view.calculationRows ?? []) counts.set(rowReasons[row.reason], (counts.get(rowReasons[row.reason]) ?? 0) + 1);
  const kept = [...[...counts].map(([text, count]) => `${text}: ${count}`), ...(view.calculationParts ?? []).map(part => partReasons[part])];
  return kept.length ? `Источник: книги учёта; прежним расчётом — ${kept.join(", ")}` : "Источник: книги учёта";
}
