import { useEffect, useState } from "react";
import { checkSummary, type Finding } from "../../core/commit-check.ts";
import type { GitAction, GitResult } from "../../core/git.ts";
import { useT } from "../i18n/use-t.tsx";

type Check = NonNullable<GitResult["check"]>;

/**
 * The commit check of what is staged, read when the form opens and whenever the index (its snapshot) or the amend choice
 * changes. `null` while it is being read or when it could not be: the commit then waits, it is never offered unchecked.
 */
export function useCommitCheck(run: (action: GitAction) => Promise<GitResult>, snapshot: string | undefined, amend: boolean, revision?: number): Check | null {
  const [check, setCheck] = useState<Check | null>(null);
  useEffect(() => {
    let active = true;
    setCheck(null);
    if (snapshot) run({kind: "commitCheck", ...(amend ? {amend: true} : {})}).then(value => { if (active) setCheck(value.check ?? null); }, () => {});
    return () => { active = false; };
  }, [run, snapshot, amend, revision]);
  return check;
}

/** The words of the kinds found, for the button that confirms them: «secrets, large files». */
export function useKindWords(findings: readonly Finding[]) {
  const t = useT();
  return checkSummary(findings).map(kind => t(kind === "secret" ? "pg.kind.secret" : kind === "large-file" ? "pg.kind.large-file" : "pg.kind.protected-branch")).join(", ");
}

/** The findings above the Commit button: kind, path and line; never a value. */
export function CheckList({findings}: {findings: readonly Finding[]}) {
  const t = useT();
  if (!findings.length) return null;
  return <div className="g-banner warn git-check" role="status" aria-label={t("pg.check-title")}>
    <strong>{t("pg.check-title")}</strong>
    <ul>{findings.slice(0, 20).map((finding, index) => <li key={index}>{finding.kind === "protected-branch"
      ? t("pg.check.protected", {branch: finding.branch})
      : finding.kind === "large-file"
        ? <>{t("pg.check.large", {mib: (finding.size / 1048576).toFixed(1)})} <span className="g-mono">{finding.path}</span></>
        : <>{t("pg.check.secret", {rule: finding.rule})} <span className="g-mono">{finding.path}{finding.line ? ":" + finding.line : ""}</span></>}</li>)}</ul>
    {findings.length > 20 && <span className="g-muted">{t("pg.check.more", {n: findings.length - 20})}</span>}
  </div>;
}
