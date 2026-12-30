import { describe, expect, it } from "vitest";
import { UI_PROJECTS_KEYS } from "./ui-projects.ts";

// Литерал переписан вручную по строкам карточки P4-03 (D363) и screens.md §2; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "projects.all", "projects.list", "projects.local", "projects.server",
  "projects.link.up", "projects.link.degraded", "projects.link.down", "projects.link.unknown",
  "projects.stale", "projects.unconfirmed",
  "projects.admission.draining", "projects.admission.revoked", "projects.admission.quarantined", "projects.admission.pending",
  "projects.noAssign", "projects.work", "projects.blocked", "projects.details", "projects.details.commit", "projects.details.none", "projects.details.copy", "projects.details.copied", "projects.details.copyFailed", "projects.details.failed", "projects.details.bb", "projects.details.source", "projects.details.sourceNone", "projects.details.state", "projects.details.state.ok", "projects.details.state.unavailable", "projects.details.state.replaced", "projects.details.state.unbound", "projects.details.campaigns", "projects.details.campaignsNone", "projects.details.campaignsFailed", "projects.details.campaign.draft", "projects.details.campaign.active", "projects.details.campaign.paused", "projects.details.campaign.completed", "projects.details.campaign.cancelled", "projects.details.campaign.unknown", "projects.unavailable", "projects.unbound", "projects.showUnbound", "projects.rebind",
  "projects.unbind", "projects.unbind.question", "projects.unbind.confirm", "projects.unbind.keep", "projects.unbind.refused", "projects.unbind.failed",
  "projects.empty", "projects.bind", "projects.selectFailed",
  "projects.dialog.title", "projects.dialog.rebind", "projects.dialog.node", "projects.dialog.bbProject", "projects.dialog.target",
  "projects.dialog.newTarget", "projects.dialog.missingTarget", "projects.dialog.newName", "projects.dialog.nameNeeded", "projects.dialog.confirm", "projects.dialog.cancel",
  "projects.candidates.empty", "projects.candidates.failed", "projects.nodeRefused", "projects.nodeMissing", "projects.refused",
  "projects.reason.repo_mismatch", "projects.reason.base_commit_unavailable", "projects.failed", "projects.bound",
  "projects.introduce.title", "projects.introduce.wishes", "projects.introduce.wishes.count", "projects.introduce.wishes.length", "projects.introduce.map", "projects.introduce.review",
  "projects.introduce.advanced", "projects.introduce.dirty", "projects.introduce.estimate", "projects.introduce.unknown",
  "projects.introduce.secret", "projects.introduce.confirm", "projects.introduce.start", "projects.introduce.reread", "projects.introduce.rereview",
  "projects.introduce.refused", "projects.introduce.failed", "projects.introduce.existing",
  "projects.introduce.target.current", "projects.introduce.target.changed", "projects.introduce.target.choose",
  "projects.map.title", "projects.map.board", "projects.map.navigation", "projects.map.overview", "projects.map.parts",
  "projects.map.howTo", "projects.map.external", "projects.map.unread", "projects.map.stale", "projects.map.mainFiles",
  "projects.map.depends", "projects.map.dependents", "projects.map.tests", "projects.map.build", "projects.map.run",
  "projects.map.check", "projects.map.install", "projects.map.unknown", "projects.map.unrun", "projects.map.none",
  "projects.map.checkedAt", "projects.map.incomplete", "projects.map.unchecked", "projects.map.error", "projects.map.loading",
  "projects.map.empty", "projects.map.started", "projects.map.reread", "projects.map.start", "projects.map.delete",
  "projects.map.confirmDelete", "projects.map.cancel", "projects.map.retry",
  "projects.map.outdated", "projects.map.more", "projects.introduce.open", "projects.map.moreUnread", "projects.map.deleteError",
  "projects.details.mapAutoRefresh", "projects.details.mapAutoRefreshError",
  "projects.map.exportTooLarge", "projects.map.exportUnavailable",
  "projects.graph.parts",
  "projects.graph.usedBy",
  "projects.graph.noLinks",
  "projects.graph.model",
  "projects.graph.confirmed",
  "projects.graph.code",
  "projects.graph.state.not_installed",
  "projects.graph.state.building",
  "projects.graph.state.ready",
  "projects.graph.state.queued",
  "projects.graph.state.empty",
  "projects.graph.staleCommit",
  "projects.graph.hidden",
  "projects.graph.hiddenLinks",
  "projects.graph.state.unsupported",
  "projects.graph.goPackage",
  "projects.graph.state.stale",
  "projects.graph.state.failed",
  "projects.graph.settings",
  "projects.graph.release",
  "projects.graph.source",
  "projects.graph.builtAt",
  "projects.graph.size",
  "projects.graph.enabledNamed",
  "projects.graph.enabled",
  "projects.graph.rebuild",
  "projects.graph.install",
  "projects.graph.installConsent",
  "projects.graph.confirmInstall",
  "projects.graph.readFailed",
  "projects.graph.writeFailed",
  "projects.graph.coverage",
];

describe("i18n area ui-projects (owner P4-03)", () => {
  it("ключи равны литералу, порядок значим", () => {
    expect([...UI_PROJECTS_KEYS]).toEqual(KEYS_LITERAL);
  });
  it("размер области — 137, повторов нет, все под projects.", () => {
    expect(UI_PROJECTS_KEYS.length).toBe(169);
    expect(new Set(UI_PROJECTS_KEYS).size).toBe(169);
    expect(UI_PROJECTS_KEYS.filter((key) => !key.startsWith("projects."))).toEqual([]);
  });
});
