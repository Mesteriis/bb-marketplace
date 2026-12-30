// The composition of the team in the header (P4-14): limits, places taken and «−»/«+» with a confirmation. A stored
// value that is not valid is shown as such, never as a number.
import { useRef, useState, type MouseEvent } from "react";
import { Decision } from "../kit/decision.tsx";
import type { LimitsInput, TeamView } from "../ports.ts";
import type { S1Translator } from "./text.ts";

type Role = "executors" | "reviewers";

/** The limits of `team.limits.set` (P3B-15). */
const MIN = 1;
const MAX = 8;

const KEYS = {
  executors: { shown: "s1.team.executors", invalid: "s1.team.invalidExecutors", set: "s1.team.setOneExecutors", less: "s1.team.lessExecutors", more: "s1.team.moreExecutors", change: "s1.team.changeExecutors" },
  reviewers: { shown: "s1.team.reviewers", invalid: "s1.team.invalidReviewers", set: "s1.team.setOneReviewers", less: "s1.team.lessReviewers", more: "s1.team.moreReviewers", change: "s1.team.changeReviewers" },
} as const;

const ROLES: readonly Role[] = ["executors", "reviewers"];

/** The command that sets one role; the other keeps its value, or becomes 1 when its own is not valid. */
function change(team: TeamView, role: Role, value: number): LimitsInput {
  const seen = { executors: team.executors.limit, reviewers: team.reviewers.limit };
  return { executors: seen.executors ?? MIN, reviewers: seen.reviewers ?? MIN, [role]: value, expected: seen };
}

function RoleLine({ t, role, value, busy, onAsk }: {
  readonly t: S1Translator;
  readonly role: Role;
  readonly value: TeamView["executors"];
  readonly busy: boolean;
  readonly onAsk: (to: number, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const keys = KEYS[role];
  const step = (label: string | undefined, text: string, to: number) => {
    const off = busy || to < MIN || to > MAX;
    return <button type="button" aria-label={label} aria-disabled={off} onClick={(event) => { if (!off) onAsk(to, event); }}>{text}</button>;
  };
  const { limit, live } = value;
  return (
    <span data-part="role">
      <span><b>{t(role === "executors" ? "s1.team.executorTitle" : "s1.team.reviewerTitle")}</b>
        <small>{role === "reviewers" && !live ? t("s1.team.ownerCheck") : live !== null && limit !== null ? t("s1.team.working", { live, limit }) : null}</small>
      </span>
      {limit === null ? (
        <>
          <span data-part="invalid">{t(keys.invalid)}</span>
          {step(t(keys.set), t("s1.team.setOne"), MIN)}
        </>
      ) : (
        <>
          {step(t(keys.less), "−", limit - 1)}
          <b title={t(keys.shown, { limit })}>{limit}</b>
          {step(t(keys.more), "+", limit + 1)}
        </>
      )}
    </span>
  );
}

export function TeamControls({ t, team, busy, onSet }: {
  readonly t: S1Translator;
  readonly team: TeamView;
  readonly busy: boolean;
  readonly onSet: (input: LimitsInput) => void;
}) {
  const [asked, setAsked] = useState<{ readonly role: Role; readonly input: LimitsInput } | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setAsked(null);
    opener.current?.focus();
  };
  const line = (role: Role) => (
    <RoleLine t={t} role={role} value={team[role]} busy={busy} onAsk={(to, event) => {
      opener.current = event.currentTarget;
      setAsked({ role, input: change(team, role, to) });
    }} />
  );
  return (
    <span data-part="team">
      {line("executors")}
      {line("reviewers")}
      {asked === null ? null : (
        <Decision title={t("s1.team.confirmTitle")} onClose={close}>
          {/* Every value the command changes, also the other role's invalid one that becomes 1. */}
          {ROLES.filter((role) => role === asked.role || asked.input[role] !== asked.input.expected[role]).map((role) => (
            <p key={role}>{t(KEYS[role].change, { from: asked.input.expected[role] ?? t("s1.invalidValue"), to: asked.input[role] })}</p>
          ))}
          <div data-part="actions">
            <button type="button" data-part="cancel" onClick={close}>{t("common.cancel")}</button>
            <button type="button" onClick={() => { onSet(asked.input); close(); }}>{t("s1.confirm")}</button>
          </div>
        </Decision>
      )}
    </span>
  );
}
