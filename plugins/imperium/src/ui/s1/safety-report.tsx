// What became of a protective command; a success says nothing, the read state does.
import { refusalReason } from "../refusal-text.ts";
import type { SafetyOutcome } from "./safety-commands.ts";
import type { S1Translator } from "./text.ts";

const WORDS = { sending: "s1.sending", unconfirmed: "s1.unconfirmed", notSent: "s1.notSent" } as const;

export function SafetyReport({ t, outcome }: { readonly t: S1Translator; readonly outcome: SafetyOutcome | undefined }) {
  if (outcome === undefined || outcome.kind === "done") return null;
  if (outcome.kind === "refused") return <p role="alert">{t("s1.refused", { reason: refusalReason(t, outcome.error, t("s1.refused.unknown")) })}</p>;
  return <p role="status">{t(WORDS[outcome.kind])}</p>;
}
