import type { Account } from "../../core/providers.ts";
import { watchReadOf, type ReadOutcome, type WatchRead, type WatchRef } from "../../core/pr-watch.ts";
import type { PullReview } from "../../core/pulls/review-port.ts";
import { reviewOf } from "./review-service.ts";

type Deps = {
  credential(accountId: string): Promise<{account: Account; token: string}>;
  review?(account: Account, token: string, path: string): PullReview;
};

/**
 * One read of a watched pull request through the forge's own detail reader (GitHub GraphQL, GitLab, Gitea and Azure
 * REST), never a write. GitHub saying the pull request is not there is `gone`; a forge that answers 5xx or cannot be
 * reached is `away`; a spent rate limit waits. The REST forges answer 404 like a refused token (PROVIDER_DENIED), so
 * they end after ten failed reads instead of at once.
 */
export function forgeWatchRead(deps: Deps): (ref: WatchRef) => Promise<ReadOutcome<WatchRead>> {
  return async ref => {
    try {
      const {account, token} = await deps.credential(ref.accountId);
      if (account.kind !== ref.forge) return {ok: false, reason: "error", message: "ACCOUNT_CHANGED"};
      const detail = await (deps.review ?? reviewOf)(account, token, ref.repo).detail(ref.number);
      return {ok: true, value: watchReadOf(detail, [detail.viewer, account.username])};
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "READ_FAILED";
      if (code === "NOT_FOUND") return {ok: false, reason: "gone", message: code};
      if (code === "PROVIDER_RATE_LIMITED") return {ok: false, reason: "rate-limited", message: code};
      if (code === "PROVIDER_UNAVAILABLE") return {ok: false, reason: "away", message: code};
      return {ok: false, reason: "error", message: code};
    }
  };
}
