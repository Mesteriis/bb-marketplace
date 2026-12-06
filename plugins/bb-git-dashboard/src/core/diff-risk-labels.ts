// The words of a file's risk labels, for any language: pure over a translate function. No I/O.
import type { MessageKey } from "./i18n/dictionary.ts";
import type { Values } from "./i18n/language.ts";
import type { BidiPosition, FileRisks } from "./diff-risks.ts";

export type Translate = (key: MessageKey, values?: Values) => string;
export type RiskLabel = {kind: "bidi" | "tests"; text: string; title: string};

/** The labels of a file's risks: «hidden direction characters (2)», «tests weakened: −3 assertions · 1 skip», each with the title that says what was counted and where. */
export function riskLabels(risks: FileRisks | null, t: Translate): RiskLabel[] {
  const labels: RiskLabel[] = [];
  if (risks?.bidi) {
    const where = (place: BidiPosition) => place.where === "path" ? t("risk.at-path", {col: place.column, ch: place.char})
      : t("risk.at-line", {line: place.line, col: place.column, ch: place.char});
    labels.push({kind: "bidi", text: t("risk.bidi", {n: risks.bidi.count}), title: t("risk.bidi-title", {places: risks.bidi.positions.map(where).join("; ")})});
  }
  const weak = risks?.weakening;
  if (weak) {
    const parts = [weak.assertionsRemoved ? t("risk.assertions", {n: weak.assertionsRemoved}) : "", weak.skipsAdded ? t("risk.skips", {n: weak.skipsAdded}) : ""].filter(Boolean);
    labels.push({kind: "tests", text: t("risk.tests", {parts: parts.join(" · ")}), title: t("risk.tests-title")});
  }
  return labels;
}
