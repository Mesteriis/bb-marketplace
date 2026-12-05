import { test } from "node:test";
import assert from "node:assert/strict";
import { branchIssues, branchTitle, buildPullDefaults, closingState, commitIssues, hasClosing, parseReviewers, templateChoice, toggleClosing } from "../src/core/pull-defaults.ts";

test("a branch name becomes a human title without type prefix, thread suffix and issue number", () => {
  assert.equal(branchTitle("feature/git-dashboard-3-pr-thr_ppqp2hzmqy"), "Git dashboard 3 pr");
  assert.equal(branchTitle("fix/123-crash_on_start"), "Crash on start");
  assert.equal(branchTitle("bugfix/issue-45-null-pointer"), "Null pointer");
  assert.equal(branchTitle("hotfix/gh-7-login"), "Login");
  assert.equal(branchTitle("chore/update-deps-3f9a2c1b"), "Update deps");
  assert.equal(branchTitle("add-login"), "Add login");
  assert.equal(branchTitle("123"), "123");
  assert.equal(branchTitle("feature/"), "feature/");
  assert.equal(branchTitle("x".repeat(300)).length, 220);
});

test("a word that only looks like a hash is kept", () => {
  assert.equal(branchTitle("fix/add-feedback"), "Add feedback");
  assert.equal(branchTitle("fix/use-decade-1234567"), "Use decade 1234567");
});

test("issue numbers come from the branch name in the listed forms only", () => {
  assert.deepEqual(branchIssues("123-fix-login"), [123]);
  assert.deepEqual(branchIssues("feature/123-fix-login"), [123]);
  assert.deepEqual(branchIssues("fix/issue-45-null"), [45]);
  assert.deepEqual(branchIssues("gh-9"), [9]);
  assert.deepEqual(branchIssues("feature/login-gh-12"), [12]);
  assert.deepEqual(branchIssues("feature/login-page"), []);
  assert.deepEqual(branchIssues("release-2024"), []);
});

test("commit messages close issues with close, fix and resolve keywords", () => {
  assert.deepEqual(commitIssues(["Fix the thing\n\nCloses #4", "resolved #5 and fixes: #6", "prefix #7", "Closed #4", "see #8"]), [4, 5, 6]);
});

test("the template is the first file found; a directory of templates gives the first by name and lists the rest", () => {
  assert.deepEqual(templateChoice("github", []), { path: null, others: [] });
  assert.deepEqual(templateChoice("github", ["docs/pull_request_template.md", "pull_request_template.md"]),
    { path: "pull_request_template.md", others: ["docs/pull_request_template.md"] });
  assert.deepEqual(templateChoice("github", [".github/PULL_REQUEST_TEMPLATE/b.md", ".github/PULL_REQUEST_TEMPLATE/a.md", ".github/PULL_REQUEST_TEMPLATE/readme.txt"]),
    { path: ".github/PULL_REQUEST_TEMPLATE/a.md", others: [".github/PULL_REQUEST_TEMPLATE/b.md"] });
  assert.deepEqual(templateChoice("gitlab", [".gitlab/merge_request_templates/Bug.md", ".gitlab/merge_request_templates/Default.md"]),
    { path: ".gitlab/merge_request_templates/Default.md", others: [".gitlab/merge_request_templates/Bug.md"] });
  assert.deepEqual(templateChoice("gitlab", [".gitlab/merge_request_templates/Zed.md", ".gitlab/merge_request_templates/Alpha.md"]).path, ".gitlab/merge_request_templates/Alpha.md");
  assert.equal(templateChoice("gitea", [".github/pull_request_template.md", ".gitea/pull_request_template.md"]).path, ".gitea/pull_request_template.md");
  assert.equal(templateChoice("azure", ["docs/pull_request_template.md", ".vsts/pull_request_template.md"]).path, ".vsts/pull_request_template.md");
  // A path no list names is not a template of that forge.
  assert.equal(templateChoice("azure", [".github/pull_request_template.md"]).path, null);
  assert.equal(templateChoice("gitlab", [".github/pull_request_template.md"]).path, null);
});

const base = { forge: "github" as const, branch: "feature/42-add-login", total: 0, commits: [], template: null, others: [], base: "origin/main" };

test("one commit above the base gives its subject as the title, several give the branch name", () => {
  const one = buildPullDefaults({ ...base, total: 1, commits: [{ subject: "Add the login form", body: "" }] });
  assert.deepEqual([one.title, one.basis.title], ["Add the login form", "commit"]);
  const two = buildPullDefaults({ ...base, total: 2, commits: [{ subject: "a", body: "" }, { subject: "b", body: "" }] });
  assert.deepEqual([two.title, two.basis.title], ["Add login", "branch"]);
  const none = buildPullDefaults(base);
  assert.deepEqual([none.title, none.basis.title], ["Add login", "branch"]);
});

test("without a template the description lists commit subjects with their bodies, cut at 600 characters, and ends with the closing line", () => {
  const long = "y".repeat(700);
  const result = buildPullDefaults({ ...base, total: 2, commits: [{ subject: "First", body: "Why it\nmatters" }, { subject: "Second", body: long }] });
  assert.equal(result.basis.body, "commits");
  assert.equal(result.body, "- First\n  Why it\n  matters\n- Second\n  " + "y".repeat(599) + "…\n\nCloses #42");
  assert.deepEqual(result.closes, [{ number: 42, source: "branch" }]);
});

test("more than 30 commits are listed up to 30 and the rest counted", () => {
  const commits = Array.from({ length: 30 }, (_, index) => ({ subject: "c" + index, body: "" }));
  const result = buildPullDefaults({ ...base, branch: "work", total: 35, commits });
  const lines = result.body.split("\n");
  assert.equal(lines.length, 31);
  assert.equal(lines[0], "- c0");
  assert.equal(lines[29], "- c29");
  assert.equal(lines[30], "…and 5 more");
});

test("a template is the description; the commit list is not added", () => {
  const result = buildPullDefaults({ ...base, branch: "work", total: 1, commits: [{ subject: "S", body: "" }], template: { path: "pull_request_template.md", text: "## What\n\n## Why\n" }, others: ["docs/pull_request_template.md"] });
  assert.deepEqual([result.template, result.otherTemplates, result.basis.body, result.body], ["pull_request_template.md", ["docs/pull_request_template.md"], "template", "## What\n\n## Why"]);
});

test("closing lines come from the branch and commit messages once each, and are not repeated where the text already has them", () => {
  const result = buildPullDefaults({ ...base, total: 1, commits: [{ subject: "Fix", body: "Fixes #7\nResolves #42" }] });
  assert.deepEqual(result.closes, [{ number: 42, source: "branch" }, { number: 7, source: "commit" }]);
  assert.equal(result.body, "- Fix\n  Fixes #7\n  Resolves #42");
  const templated = buildPullDefaults({ ...base, template: { path: "t.md", text: "Closes #42\n" }, branch: "42-x" });
  assert.equal(templated.body, "Closes #42");
});

test("Azure gets no closing lines, with the reason", () => {
  const result = buildPullDefaults({ ...base, forge: "azure", template: { path: "pull_request_template.md", text: "text" } });
  assert.deepEqual([result.body, result.closing, result.closes], ["text", "none", [{ number: 42, source: "branch" }]]);
  assert.match(result.closingReason ?? "", /AB#/);
  assert.equal(buildPullDefaults(base).closing, "closes");
  assert.equal(buildPullDefaults(base).closingReason, null);
});

test("a long description is cut under the schema limit with a note, keeping the closing line", () => {
  const result = buildPullDefaults({ ...base, template: { path: "t.md", text: "z".repeat(9000) } });
  assert.equal(result.body.length <= 8000, true);
  assert.equal(result.body.endsWith("\n\nCloses #42"), true);
  assert.match(result.body, /\(truncated\)/);
});

test("the closing line is found and toggled by number without touching other text", () => {
  assert.equal(hasClosing("a\nCloses #5\nb", 5), true);
  assert.equal(hasClosing("Closes #50", 5), false);
  assert.equal(hasClosing("fixes: #5", 5), true);
  assert.equal(toggleClosing("text", 5, true), "text\n\nCloses #5");
  assert.equal(toggleClosing("text\n\nCloses #5", 5, false), "text");
  assert.equal(toggleClosing("", 5, true), "Closes #5");
  assert.equal(toggleClosing("text\n\nCloses #4", 5, true), "text\n\nCloses #4\nCloses #5");
  assert.equal(toggleClosing("keep Closes #5 in a sentence", 5, false), "keep Closes #5 in a sentence");
});

test("reviewers are typed comma separated: each name once, checked against the name rule, ten at most, Azure by identifier", () => {
  assert.deepEqual(parseReviewers("github", " ann, bob ,,Ann,cy_2 "), { names: ["ann", "bob", "cy_2"], invalid: [], tooMany: false, problem: null });
  assert.deepEqual(parseReviewers("github", ""), { names: [], invalid: [], tooMany: false, problem: null });
  assert.deepEqual(parseReviewers("github", "ann, b d, -x").invalid, ["b d", "-x"]);
  assert.equal(parseReviewers("github", Array.from({ length: 11 }, (_, index) => "r" + index).join(",")).tooMany, true);
  assert.equal(parseReviewers("github", Array.from({ length: 10 }, (_, index) => "r" + index).join(",")).tooMany, false);
  assert.equal(parseReviewers("azure", "ann").problem, "azure-id");
  assert.equal(parseReviewers("azure", "0b1f6c2e-1111-4222-8333-444455556666").problem, null);
});

test("a year at the start of a branch name is not an issue number, a number after issue- or gh- always is", () => {
  assert.deepEqual(branchIssues("2024-q4-report"), []);
  assert.deepEqual(branchIssues("2025-01-feature"), []);
  assert.deepEqual(branchIssues("feature/2024-q4-report"), []);
  assert.deepEqual(branchIssues("1990-12"), []);
  assert.deepEqual(branchIssues("2100-q1"), []);
  assert.deepEqual(branchIssues("2024-fix-login"), [2024]);
  assert.deepEqual(branchIssues("2101-q4-report"), [2101]);
  assert.deepEqual(branchIssues("1989-q4"), [1989]);
  assert.deepEqual(branchIssues("gh-2024-01"), [2024]);
  assert.deepEqual(branchIssues("issue-2025-q4"), [2025]);
  assert.equal(branchTitle("2024-q4-report"), "2024 q4 report");
  assert.equal(branchTitle("feature/2025-01-feature"), "2025 01 feature");
  assert.equal(branchTitle("2024-fix-login"), "Fix login");
});

test("closing lines are written for twenty issues at most, the rest only counted; the description stays within the limit", () => {
  const body = Array.from({ length: 50 }, (_, index) => "Closes #" + (index + 1)).join("\n");
  const result = buildPullDefaults({ ...base, branch: "work", total: 1, commits: [{ subject: "S", body }], template: { path: "t.md", text: "x".repeat(7990) } });
  assert.equal(result.closes.length, 20);
  assert.equal(result.basis.moreCloses, 30);
  assert.equal(result.body.length <= 8000, true);
  assert.equal(result.body.split("\n").filter(line => line.startsWith("Closes #")).length, 20);
  assert.equal(result.body.includes("more"), false);
  const few = buildPullDefaults({ ...base, branch: "work", total: 1, commits: [{ subject: "S", body: "Closes #3" }], template: { path: "t.md", text: "x" } });
  assert.deepEqual([few.basis.moreCloses, few.closes.length], [0, 1]);
});

test("a closing statement inside a sentence cannot be taken out by the check box", () => {
  assert.equal(closingState("text", 5), "off");
  assert.equal(closingState("text\n\nCloses #5", 5), "on");
  assert.equal(closingState("This fixes #5 for good", 5), "inline");
  assert.equal(closingState("This fixes #5 for good\nCloses #5", 5), "inline");
  assert.equal(closingState("a\nFixes: #5\nb", 5), "on");
  assert.equal(closingState("Closes #50", 5), "off");
});
