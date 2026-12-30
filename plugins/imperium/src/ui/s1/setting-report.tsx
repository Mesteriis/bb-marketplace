// What became of a settings command (P4-14), in the header.
import { refusalReason } from "../refusal-text.ts";
import type { SettingName, SettingOutcome } from "./setting-commands.ts";
import type { S1Translator } from "./text.ts";

const WORDS = { sending: "s1.sending", checking: "s1.confirming", saved: "s1.saved", pending: "s1.pending", unconfirmed: "s1.unconfirmed", notSent: "s1.notSent" } as const;
const CONFLICT = { team: "s1.team.conflict", launch: "s1.launch.conflict" } as const;

export function SettingReport({ t, name, outcome }: { readonly t: S1Translator; readonly name: SettingName; readonly outcome: SettingOutcome | undefined }) {
  if (outcome === undefined) return null;
  if (outcome.kind === "refused") return <p role="alert">{t("s1.refused", { reason: refusalReason(t, outcome.error, t("s1.refused.unknown")) })}</p>;
  if (outcome.kind === "conflict") return <p role="alert">{t(CONFLICT[name])}</p>;
  return <p role="status">{t(WORDS[outcome.kind])}</p>;
}
