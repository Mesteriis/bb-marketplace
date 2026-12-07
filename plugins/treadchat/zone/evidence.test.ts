// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/evidence.test.ts (the changes and fixture cases are dropped with the changes field)
import { describe, expect, it } from "vitest";
import { claimSpans, evidenceMarkdown, placeClaims, supportCounts } from "./evidence.js";
import { parseView, type Evidence } from "./schema.js";
import { itemThreadPrompt } from "./thread-prompt.js";

const DRAFT =
  "Two volunteers maintain acme/widgets in their evenings. It is a dependency of 1,400 public projects, and its release queue is four months behind.\n\n- 212 open issues, 38 of them security reports waiting on triage\n- No maintainer is paid for the work";

const GRANT_EVIDENCE = [
  {
    id: "volunteers",
    claim: "Two volunteers maintain acme/widgets in their evenings.",
    support: "full",
    sources: [
      { quote: "octocat and hubber review every pull request, both outside their day jobs.", source: "maintainers.md › Who we are" },
      { quote: "Both maintainers log about four hours a week, all outside work.", source: "release-notes.md › 3.9.0" },
    ],
  },
  {
    id: "dependents",
    claim: "a dependency of 1,400 public projects",
    support: "full",
    sources: [{ quote: "1,400 public projects depend on acme/widgets.", source: "GitHub › Dependents", url: "https://github.com/acme/widgets/network/dependents" }],
  },
  {
    id: "release-queue",
    claim: "its release queue is four months behind",
    support: "partial",
    note: "The notes date the wait from June, three months ago, not four.",
    sources: [{ quote: "The 4.0 release has waited on two security reports since June.", source: "release-notes.md › 4.0 (unreleased)" }],
  },
  {
    id: "open-issues",
    claim: "212 open issues",
    support: "full",
    sources: [{ quote: "212 Open · 1,893 Closed", source: "GitHub › Issues", url: "https://github.com/acme/widgets/issues" }],
  },
  { id: "security-reports", claim: "38 of them security reports waiting on triage", support: "none", note: "No source counts the security reports. The tracker's security label shows 31 open." },
  {
    id: "unpaid",
    claim: "No maintainer is paid for the work",
    support: "full",
    sources: [{ quote: "Neither maintainer receives a salary or sponsorship for acme/widgets.", source: "funding.md › Sponsors" }],
  },
];

const view = (item: object, extra: object = {}) =>
  JSON.stringify({ title: "Grant", ...extra, sections: [{ items: [{ id: "need", title: "Need", ...item }] }] });

const need = parseView(view({ draft: DRAFT, evidence: GRANT_EVIDENCE })).sections[0]!.items[0]!;
const viewTitle = "Grant: Acme Foundation Open Tools Fund";

const claim = (id: string, text: string, support: Evidence["support"] = "full"): object => ({ id, claim: text, support });

describe("evidence schema", () => {
  it("fills in an entry's sources", () => {
    const item = parseView(view({ draft: "Two volunteers maintain it.", evidence: [claim("a", "Two volunteers")] })).sections[0]!.items[0]!;
    expect(item.evidence).toEqual([{ id: "a", claim: "Two volunteers", support: "full", sources: [] }]);
  });

  it("refuses a claim that is not quoted exactly from the proposed text", () => {
    expect(() => parseView(view({ draft: "Two volunteers maintain it.", evidence: [claim("a", "Three volunteers")] }))).toThrow(
      /evidence\.0\.claim: a claim must be quoted exactly/,
    );
  });

  it("refuses a repeated id, and evidence in a list view", () => {
    expect(() => parseView(view({ draft: "A and B.", evidence: [claim("a", "A"), claim("a", "B")] }))).toThrow(/duplicate evidence id "a"/);
    expect(() =>
      parseView(view({ draft: "A", actions: [{ type: "message", label: "Add", text: "Add {draft}" }], evidence: [claim("a", "A")] }, { layout: "list" })),
    ).toThrow(/evidence needs the "cards" layout/);
  });
});

describe("placing claims", () => {
  it("finds each claim in a line, earliest first, numbered in the item's order", () => {
    const line = "Two volunteers maintain acme/widgets in their evenings. It is a dependency of 1,400 public projects, and its release queue is four months behind.";
    expect(claimSpans(line, need.evidence).map((span) => [span.number, line.slice(span.start, span.end)])).toEqual([
      [1, "Two volunteers maintain acme/widgets in their evenings."],
      [2, "a dependency of 1,400 public projects"],
      [3, "its release queue is four months behind"],
    ]);
  });

  it("drops a claim that overlaps an earlier one", () => {
    const evidence = parseView(view({ draft: "one two three", evidence: [claim("a", "one two"), claim("b", "two three")] })).sections[0]!.items[0]!.evidence;
    expect(claimSpans("one two three", evidence).map((span) => span.evidence.id)).toEqual(["a"]);
  });

  it("moves a claim edited out of the text to missing, keeping its number", () => {
    expect(placeClaims(need.draft, need.evidence).missing).toEqual([]);
    const edited = need.draft.replace("212 open issues", "About 200 open issues");
    const { present, missing } = placeClaims(edited, need.evidence);
    expect(present.map(({ number }) => number)).toEqual([1, 2, 3, 5, 6]);
    expect(missing.map(({ evidence, number }) => [number, evidence.claim])).toEqual([[4, "212 open issues"]]);
  });

  it("counts claims by support", () => {
    expect(supportCounts(need.evidence)).toEqual({ full: 4, partial: 1, none: 1 });
  });
});

describe("evidence in a new thread's prompt", () => {
  it("lists each claim with its support, doubt, and quoted sources", () => {
    const markdown = evidenceMarkdown(need.evidence);
    expect(markdown).toContain('3. Partly supported: "its release queue is four months behind"\n   - Doubt: The notes date the wait from June');
    expect(markdown).toContain('   - "1,400 public projects depend on acme/widgets." ([GitHub › Dependents](https://github.com/acme/widgets/network/dependents))');
    expect(itemThreadPrompt(viewTitle, need, "thr_src")).toContain(markdown);
  });
});
