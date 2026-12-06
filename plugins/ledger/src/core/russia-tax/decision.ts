// The owner's decision of 06.12.2026 (on the lawyers' answer): income from Russia is not shown in the Spanish
// calculations and returns. The switch «Учитывать в расчётах» stays, off by default; a year with it on is said to
// contradict the decision and is never turned off silently. No legal reasons here: the decision is the owner's.

export const russiaIncomeDecision = "По решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается.";

/** Said for a year whose switch is on. */
export const russiaIncludedWarning = (year: number) =>
  `Включён учёт дохода из России за ${year} — противоречит решению от 06.12.2026. Решение за владельцем: выключить — во вкладке «Россия и резидентство».`;
