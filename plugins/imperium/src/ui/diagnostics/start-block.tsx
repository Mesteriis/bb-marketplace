// «Запуск»: how this start of the plugin went.
import { catalogueText } from "../refusal-text.ts";
import { Block } from "./block.tsx";
import { fieldsOf, shown, type DiagTranslator } from "./text.ts";

/** The cause by the words of the catalogue, with its code; a code with no words stays a code. */
function causeOf(t: DiagTranslator, reason: unknown): string {
  const words = typeof reason === "string" ? catalogueText(t, reason) : undefined;
  return words === undefined ? shown(t, reason) : `${words} (${String(reason)})`;
}

export function StartBlock({ t, start }: { readonly t: DiagTranslator; readonly start: unknown }) {
  const { outcome, step, reason, journal, bootId } = fieldsOf(start) ?? {};
  return (
    <Block t={t} name="start" title={t("diag.block.start")} value={start}>
      <p>{t("diag.start.outcome", { value: shown(t, outcome) })}</p>
      <p>{t("diag.start.step", { value: shown(t, step) })}</p>
      <p>{t("diag.start.reason", { value: causeOf(t, reason) })}</p>
      <p>{t("diag.start.journal", { value: journal === null ? t("diag.unknown") : shown(t, journal) })}</p>
      <p>{t("diag.start.boot", { value: shown(t, bootId) })}</p>
    </Block>
  );
}
