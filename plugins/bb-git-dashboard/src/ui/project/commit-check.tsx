import { useCallback, useEffect, useReducer, useState } from "react";
import { checkSummary, visibleControls, type Finding } from "../../core/commit-check.ts";
import { checkReducer, failureReason, type CheckState } from "../../core/commit-check-state.ts";
import type { GitAction, GitResult } from "../../core/git.ts";
import { useT } from "../i18n/use-t.tsx";

type Check = NonNullable<GitResult["check"]>;

/**
 * The commit check of what is staged, read when the form opens and whenever the index (its snapshot) or the amend choice
 * changes. While it is being read, or when it failed (`failed` carries the reason and `retry` reads it again), `check` is
 * null: the commit waits, it is never offered unchecked.
 */
export function useCommitCheck(run: (action: GitAction) => Promise<GitResult>, snapshot: string | undefined, amend: boolean, revision?: number):
  {check: Check | null; failed: string | null; retry(): void} {
  const [state, dispatch] = useReducer(checkReducer, {status: "reading"} as CheckState);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    dispatch({kind: "start"});
    if (snapshot) run({kind: "commitCheck", ...(amend ? {amend: true} : {})}).then(
      value => { if (active) dispatch({kind: "ok", check: value.check}); },
      cause => { if (active) dispatch({kind: "fail", reason: failureReason(cause)}); });
    return () => { active = false; };
  }, [run, snapshot, amend, revision, attempt]);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  return {check: state.status === "ready" ? state.check : null, failed: state.status === "failed" ? state.reason : null, retry};
}

/** The words of the kinds found, for the button that confirms them: «secrets, large files». */
export function useKindWords(findings: readonly Finding[]) {
  const t = useT();
  const word = {secret: "pg.kind.secret", "large-file": "pg.kind.large-file", "protected-branch": "pg.kind.protected-branch", "hidden-bidi": "pg.kind.hidden-bidi", unscanned: "pg.kind.unscanned"} as const;
  return checkSummary(findings).map(kind => t(word[kind])).join(", ");
}

/** The check failed: its reason and a retry, in place of the findings. */
export function CheckFailed({reason, retry}: {reason: string; retry(): void}) {
  const t = useT();
  return <div className="g-banner warn git-check" role="alert">
    <span>{t("pg.check-failed", {reason})}</span>
    <button type="button" className="g-btn sm" onClick={retry}>{t("pg.check-retry")}</button>
  </div>;
}

function line(finding: Finding, t: ReturnType<typeof useT>) {
  switch (finding.kind) {
    case "protected-branch": return t("pg.check.protected", {branch: finding.branch});
    case "hidden-bidi": return <>{t(finding.line ? "pg.check.bidi" : "pg.check.bidi-path")} <span className="g-mono"><bdi>{visibleControls(finding.path)}</bdi>{finding.line ? ":" + finding.line : ""}</span></>;
    case "large-file": return <>{t("pg.check.large", {mib: (finding.size / 1048576).toFixed(1)})} <span className="g-mono"><bdi>{visibleControls(finding.path)}</bdi></span></>;
    case "unscanned": return finding.rule === "too-many-files" ? t("pg.check.unscanned-files", {n: finding.count})
      : <>{t(finding.rule === "diff-truncated" ? "pg.check.unscanned-diff" : finding.rule === "not-utf8" ? "pg.check.unscanned-utf8" : "pg.check.unscanned-line")} <span className="g-mono"><bdi>{visibleControls(finding.path)}</bdi>{finding.line ? ":" + finding.line : ""}</span></>;
    case "secret": return <>{t("pg.check.secret", {rule: finding.rule})} <span className="g-mono"><bdi>{visibleControls(finding.path)}</bdi>{finding.line ? ":" + finding.line : ""}</span></>;
  }
}

/** The findings above the Commit button: kind, path and line; never a value. */
export function CheckList({findings, omitted = 0}: {findings: readonly Finding[]; omitted?: number}) {
  const t = useT();
  if (!findings.length) return null;
  return <div className="g-banner warn git-check" role="status" aria-label={t("pg.check-title")}>
    <strong>{t("pg.check-title")}</strong>
    <ul>{findings.slice(0, 20).map((finding, index) => <li key={index}>{line(finding, t)}</li>)}</ul>
    {findings.length > 20 || omitted > 0 ? <span className="g-muted">{t("pg.check.more", {n: Math.max(0, findings.length - 20) + omitted})}</span> : null}
  </div>;
}
