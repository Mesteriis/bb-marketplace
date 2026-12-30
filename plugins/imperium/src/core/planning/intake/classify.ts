// P5-02: вид запроса. Из текста он не выводится (ADR-0006 §6): выше `discussion` поднимает только явный вердикт.
// Закрытая таблица вердиктов карточки (D539). Ролей функция не знает: кто вправе, решает право операции (P5-02b).
export type VerdictSource =
  | { readonly changeDecision: true }
  | {
    readonly via: "ui" | "cli" | "tool" | "scheduler" | "federation";
    readonly actorKind: "user" | "agent" | "automation" | "peer_node";
    readonly ownerProof: boolean;
  };

export interface Verdict {
  /** Значение приходит извне: неизвестное — `verdict_invalid`. */
  readonly value: string;
  readonly source: VerdictSource;
}

export interface Classification {
  readonly kind: "discussion" | "proposal" | "directive";
  readonly state: "received" | "clarifying";
  readonly refused?: "verdict_invalid" | "verdict_refused";
}

const PLAIN: Classification = { kind: "discussion", state: "received" };

// Признаки сравниваются строго с `true`: источник собирают снаружи, а от него зависит повышение вида.
const isDecision = (source: VerdictSource): boolean => "changeDecision" in source && source.changeDecision === true;

/** Решение `change.decide` либо проверенное доказательство владельца из панели или инструмента. */
const isOwner = (source: VerdictSource): boolean =>
  isDecision(source)
  || ("ownerProof" in source && source.ownerProof === true && (source.via === "ui" || source.via === "tool"));

const mayPropose = (source: VerdictSource): boolean =>
  isOwner(source)
  || ("via" in source
    && ((source.via === "ui" && source.actorKind === "user") || (source.via === "tool" && source.actorKind === "agent")));

const RULES: ReadonlyMap<string, { readonly allows: (source: VerdictSource) => boolean; readonly result: Classification }> = new Map([
  ["directive", { allows: isOwner, result: { kind: "directive", state: "received" } }],
  ["proposal", { allows: mayPropose, result: { kind: "proposal", state: "received" } }],
  // Неясное сообщение обязательств не создаёт: вид не повышается.
  ["unclear", { allows: mayPropose, result: { kind: "discussion", state: "clarifying" } }],
]);

export function classify(verdict?: Verdict): Classification {
  if (verdict === undefined) return PLAIN;
  const rule = RULES.get(verdict.value);
  if (rule === undefined) return { ...PLAIN, refused: "verdict_invalid" };
  return rule.allows(verdict.source) ? rule.result : { ...PLAIN, refused: "verdict_refused" };
}
