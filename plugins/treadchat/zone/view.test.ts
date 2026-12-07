// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/view.test.ts (only the schema, draft, note, thread, review and prompt cases; store, banner, panel, command and changes cases are not part of this layer)
import { describe, expect, it } from "vitest";
import { dismissLabelOf, fillDraft, fillNote, isQuiet, itemThreads, messageTargets, parseView, threadElsewhere, usesDraft, usesNote } from "./schema.js";
import { feedbackLabel, feedbackMessage, hasFeedback, imageMime, isBeforeAfter } from "./review.js";
import { itemThreadPrompt } from "./thread-prompt.js";

const triage = parseView(
  JSON.stringify({
    title: "Triage: acme/widgets milestone 4.2",
    sections: [
      {
        title: "Ready",
        items: [
          {
            id: "issue-101",
            title: "#101 Export widgets as CSV",
            url: "https://github.com/acme/widgets/issues/101",
            summary: "Two customers asked for it.",
            details: "Needs a streaming writer.",
            draft: "Planned for 4.2.",
            actions: [{ type: "message", label: "Post", text: "Post: {draft}" }],
          },
        ],
      },
      { items: [{ id: "issue-123", title: "#123 Dark mode for the dashboard" }, { id: "issue-124", title: "#124 Dark mode for the dashboard" }] },
    ],
  }),
);

const find = (view: ReturnType<typeof parseView>, id: string) => view.sections.flatMap((section) => section.items).find((item) => item.id === id)!;

describe("parseView", () => {
  it("fills in defaults for badges, summary, details, and actions", () => {
    const view = parseView(JSON.stringify({ title: "T", sections: [{ items: [{ id: "a", title: "A", badges: [{ label: "x" }] }] }] }));
    const [item] = view.sections[0]!.items;
    expect(item).toMatchObject({ summary: "", details: "", actions: [], badges: [{ label: "x", tone: "neutral" }] });
    expect(view.sections[0]!.title).toBe("");
  });

  it("takes an already parsed object as well as JSON text", () => {
    expect(parseView({ title: "T", sections: [{ items: [{ id: "a", title: "A" }] }] }).title).toBe("T");
    expect(() => parseView("{nope")).toThrow(/That file is not JSON/);
  });

  it("names the field that is wrong, so the agent can fix its file", () => {
    const bad = { title: "T", sections: [{ items: [{ id: "a", title: "A", actions: [{ type: "shell", label: "x" }] }] }] };
    expect(() => parseView(JSON.stringify(bad))).toThrow(/sections\.0\.items\.0\.actions\.0\.type/);
  });

  it("rejects duplicate item ids, since decisions are kept by id", () => {
    const bad = { title: "T", sections: [{ items: [{ id: "a", title: "A" }] }, { items: [{ id: "a", title: "B" }] }] };
    expect(() => parseView(JSON.stringify(bad))).toThrow(/sections\.1\.items\.0\.id: duplicate item id "a"/);
  });

  it("round-trips a parsed view", () => {
    expect(parseView(JSON.stringify(triage))).toEqual(triage);
  });
});

describe("item url", () => {
  it("takes a web address and rejects anything else", () => {
    const view = (url: string) => JSON.stringify({ title: "t", sections: [{ items: [{ id: "a", title: "A", url }] }] });
    expect(parseView(view("https://github.com/acme/widgets/pull/412#discussion_r1")).sections[0]!.items[0]!.url).toContain("discussion_r1");
    expect(() => parseView(view("not a url"))).toThrow(/url/);
  });
});

describe("list layout", () => {
  const add = { type: "message", label: "Add", text: "Add Milk" };

  it("defaults to cards, so a view that does not ask is unchanged", () => {
    expect(triage.layout).toBe("cards");
    expect(dismissLabelOf(triage, triage.sections[0]!.items[0]!)).toBe("Dismiss");
    // An item with no buttons is still something to decide in a cards view.
    expect(isQuiet(triage, find(triage, "issue-123"))).toBe(false);
  });

  it("takes dismissLabel from the item, then its section, then the view", () => {
    const view = parseView(
      JSON.stringify({
        title: "T",
        dismissLabel: "Skip",
        sections: [
          { items: [{ id: "a", title: "A" }, { id: "b", title: "B", dismissLabel: "Not now" }] },
          { dismissLabel: "Pass", items: [{ id: "c", title: "C" }] },
        ],
      }),
    );
    expect(["a", "b", "c"].map((id) => dismissLabelOf(view, find(view, id)))).toEqual(["Skip", "Not now", "Pass"]);
  });

  it("refuses a visual review, and more buttons than fit on a row", () => {
    const variations = [
      { label: "Original", image: "/tmp/a.png" },
      { label: "A", image: "/tmp/b.png" },
    ];
    const one = (item: Record<string, unknown>) => JSON.stringify({ title: "T", layout: "list", sections: [{ items: [{ id: "a", title: "A", ...item }] }] });
    expect(() => parseView(one({ variations }))).toThrow(/sections\.0\.items\.0\.variations: a visual review needs the "cards" layout/);
    expect(() => parseView(one({ actions: [0, 1, 2, 3].map((i) => ({ ...add, label: `Add ${i}` })) }))).toThrow(/at most 3 buttons/);
    expect(() => parseView(one({ actions: [add, { ...add, label: "B" }, { ...add, label: "C" }] }))).not.toThrow();
  });

  it("makes an item with no buttons a plain row", () => {
    const view = parseView(JSON.stringify({ title: "T", layout: "list", sections: [{ items: [{ id: "a", title: "A" }, { id: "b", title: "B", actions: [add] }] }] }));
    expect([isQuiet(view, find(view, "a")), isQuiet(view, find(view, "b"))]).toEqual([true, false]);
  });
});

describe("item drafts", () => {
  const post = { type: "message" as const, label: "Post and close", text: "Post on #7, then close:\n\n{draft}", primary: true };
  const keep = { type: "message" as const, label: "Post", text: "Post on #7, leave it open:\n\n{draft}", primary: false };

  function viewWith(item: Record<string, unknown>) {
    return JSON.stringify({ title: "T", sections: [{ items: [{ id: "a", title: "A", ...item }] }] });
  }

  it("lets several buttons share one draft", () => {
    const view = parseView(viewWith({ draft: "Done in #9.", draftLabel: "Comment to post", actions: [post, keep] }));
    const item = view.sections[0]!.items[0]!;
    expect(item.draft).toBe("Done in #9.");
    expect(item.actions.every(usesDraft)).toBe(true);
  });

  it("fills {draft} with the user's edit, or the original when unchanged", () => {
    expect(fillDraft(post, "Done in #9.", "Done in #9 and #10.")).toEqual({
      action: { ...post, text: "Post on #7, then close:\n\nDone in #9 and #10." },
      edited: true,
    });
    expect(fillDraft(keep, "Done in #9.", undefined)).toEqual({
      action: { ...keep, text: "Post on #7, leave it open:\n\nDone in #9." },
      edited: false,
    });
  });

  it("keeps a $ in the user's text as written", () => {
    expect(fillDraft(post, "x", "costs $1 and $&").action).toMatchObject({ text: "Post on #7, then close:\n\ncosts $1 and $&" });
  });

  it("refuses {draft} on an item with no draft", () => {
    expect(() => parseView(viewWith({ actions: [post] }))).toThrow(/uses \{draft\} but the item has no draft/);
  });
});

describe("one-line drafts", () => {
  const other = { type: "message" as const, label: "Use this", text: "For apples, use: {draft}", primary: false };
  const plain = { type: "message" as const, label: "Go", text: "Go", primary: true };

  function viewWith(item: Record<string, unknown>) {
    return JSON.stringify({ title: "T", sections: [{ items: [{ id: "a", title: "A", ...item }] }] });
  }

  it("defaults to markdown, and takes a text field that starts empty", () => {
    expect(parseView(viewWith({ draft: "x", actions: [other] })).sections[0]!.items[0]!.draftFormat).toBe("markdown");
    const item = parseView(viewWith({ draftFormat: "text", draftLabel: "Something else", draftPlaceholder: "Fuji ×12, or another product", actions: [plain, other] })).sections[0]!.items[0]!;
    expect(item).toMatchObject({ draft: "", draftFormat: "text", draftPlaceholder: "Fuji ×12, or another product" });
  });

  it("refuses a text draft over one line, with no button to send it, or a placeholder on markdown", () => {
    expect(() => parseView(viewWith({ draftFormat: "text", draft: "a\nb", actions: [other] }))).toThrow(/draft: a "text" draft is one line/);
    expect(() => parseView(viewWith({ draftFormat: "text", actions: [plain] }))).toThrow(/draftFormat: a "text" draft needs a message or thread button/);
    expect(() => parseView(viewWith({ draft: "x", draftPlaceholder: "y", actions: [other] }))).toThrow(/draftPlaceholder: a placeholder needs "draftFormat": "text"/);
  });

  it("lets only a card's text draft start empty, since a list row sends it without a check", () => {
    const list = JSON.stringify({ title: "T", layout: "list", sections: [{ items: [{ id: "a", title: "A", draftFormat: "text", actions: [other] }] }] });
    expect(() => parseView(list)).toThrow(/uses \{draft\} but the item has no draft/);
  });

  it("fills {draft} with what was typed, which is not an edit when the field started empty", () => {
    expect(fillDraft(other, "", "Fuji ×12")).toEqual({ action: { ...other, text: "For apples, use: Fuji ×12" }, edited: false });
    const thread = { type: "thread" as const, label: "Look it up", primary: false, project: "personal", title: "Look up", prompt: "Find {draft} at the store." };
    expect(fillDraft(thread, "", "oat milk").action).toMatchObject({ prompt: "Find oat milk at the store." });
  });
});

describe("visual review", () => {
  const review = {
    title: "Rows",
    sections: [
      {
        items: [
          {
            id: "review-rows",
            title: "Row layout: 3 directions",
            variations: [
              { label: "Original", image: "shots/original.png" },
              { label: "A. Sections", description: "Headings", image: "shots/a.png" },
              { label: "B. Dates right", image: "/tmp/b.webp" },
            ],
          },
        ],
      },
    ],
  };
  const item = () => parseView(JSON.stringify(review)).sections[0]!.items[0]!;

  it("needs the original and at least one alternative", () => {
    expect(item().variations).toHaveLength(3);
    const one = { ...review, sections: [{ items: [{ ...review.sections[0]!.items[0]!, variations: [review.sections[0]!.items[0]!.variations[0]!] }] }] };
    expect(() => parseView(JSON.stringify(one))).toThrow(/at least two variations/);
  });

  it("knows which files the panel can show", () => {
    expect(imageMime("a.PNG")).toBe("image/png");
    expect(imageMime("a.jpeg")).toBe("image/jpeg");
    expect(imageMime("a.svg")).toBeNull();
  });

  it("writes the pick and every note into one message", () => {
    const message = feedbackMessage(item(), { pick: 2, notes: ["", "headings good,\n but too tall", "use A's headings"], overall: " keep overdue red " });
    expect(message).toBe(
      [
        'Visual review feedback on "Row layout: 3 directions":',
        "",
        "Pick: **B. Dates right**",
        "",
        "- A. Sections: headings good, but too tall",
        "- B. Dates right: use A's headings",
        "",
        "Overall: keep overdue red",
      ].join("\n"),
    );
    expect(feedbackMessage(item(), { pick: null, notes: ["too busy"], overall: "" })).toContain("Pick: none of them yet.");
  });

  it("treats the original and one alternative as a before and after", () => {
    const pair = { ...item(), title: "Group the rows", variations: item().variations.slice(0, 2) };
    expect(isBeforeAfter(item())).toBe(false);
    expect(isBeforeAfter(pair)).toBe(true);
    expect(feedbackMessage(pair, { pick: 1, notes: ["", ""], overall: " keep the count " })).toBe(
      ['Before and after feedback on "Group the rows":', "", "Decision: **build it** (A. Sections)", "", "Note: keep the count"].join("\n"),
    );
    expect(feedbackMessage(pair, { pick: null, notes: ["", ""], overall: "too tall" })).toContain("Decision: not yet");
    expect(feedbackLabel(pair, { pick: 1, notes: [], overall: "" })).toBe("Build it");
    expect(feedbackLabel(pair, { pick: null, notes: [], overall: "x" })).toBe("Note sent");
    expect(feedbackLabel(item(), { pick: 2, notes: [], overall: "" })).toBe("Picked B. Dates right");
  });

  it("has nothing to send until something is picked or written", () => {
    expect(hasFeedback({ pick: null, notes: ["", " "], overall: "" })).toBe(false);
    expect(hasFeedback({ pick: 0, notes: [], overall: "" })).toBe(true);
    expect(hasFeedback({ pick: null, notes: ["", "x"], overall: "" })).toBe(true);
  });
});

describe("itemThreadPrompt", () => {
  it("carries the item's title, link, summary, and details, and names the thread it came from", () => {
    const item = triage.sections[0]!.items[0]!;
    const prompt = itemThreadPrompt(triage.title, item, "thr_src");
    expect(prompt).toContain('from "Triage: acme/widgets milestone 4.2" in @thread:thr_src');
    expect(prompt).toContain("## #101 Export widgets as CSV\n\nhttps://github.com/acme/widgets/issues/101");
    expect(prompt).toContain(item.summary);
    expect(prompt).toContain(item.details);
    expect(prompt).not.toContain(item.draft);
  });

  it("leaves out what the item does not have", () => {
    const item = triage.sections[1]!.items[1]!;
    expect(itemThreadPrompt("V", item, "thr_src")).toBe('Dig further into this item from "V" in @thread:thr_src.\n\n## #124 Dark mode for the dashboard');
  });
});

describe("push-back note", () => {
  const view = (item: object) =>
    JSON.stringify({
      title: "T",
      sections: [
        {
          items: [
            {
              id: "need",
              title: "Need",
              draft: "Two volunteers maintain acme/widgets.",
              actions: [
                { type: "message", label: "Revise", text: "Revise Need. {note}\n\n{draft}" },
                { type: "message", label: "Accept", text: "Accept Need:\n\n{draft}", primary: true },
              ],
              ...item,
            },
          ],
        },
      ],
    });

  it("takes a note field for buttons that use {note}, and names what is wrong otherwise", () => {
    const item = parseView(view({ note: { placeholder: "What to change for round 3" } })).sections[0]!.items[0]!;
    expect(item.note).toEqual({ label: "Note", placeholder: "What to change for round 3" });
    expect(usesNote(item.actions[0]!)).toBe(true);
    expect(usesNote(item.actions[1]!)).toBe(false);
    expect(() => parseView(view({}))).toThrow(/uses \{note\} but the item has no note field/);
    expect(() => parseView(view({ note: {}, actions: [{ type: "message", label: "Accept", text: "Accept Need:\n\n{draft}" }] }))).toThrow(
      /a note field needs a message or thread button that uses \{note\}/,
    );
  });

  it("puts the note where the button says, or nothing when none was written", () => {
    const item = parseView(view({ note: {} })).sections[0]!.items[0]!;
    expect(fillNote(item.actions[0]!, "Shorter, and name the security queue.")).toMatchObject({ text: "Revise Need. Shorter, and name the security queue.\n\n{draft}" });
    expect(fillNote(item.actions[0]!, "")).toMatchObject({ text: "Revise Need. \n\n{draft}" });
  });
});

describe("messages to another thread", () => {
  const view = JSON.stringify({
    title: "Resume",
    sections: [
      {
        items: [
          {
            id: "experience",
            title: "Experience",
            draft: "Led the widgets export for acme/widgets.",
            note: {},
            actions: [
              { type: "message", label: "Accept", text: "Accept Experience:\n\n{draft}", primary: true },
              { type: "message", label: "Revise", text: "Revise Experience. {note}\n\n{draft}", threadId: "thr_section1" },
            ],
            related: {
              entries: [
                { id: "export", text: "Shipped CSV export.", action: { type: "link", label: "Open", url: "https://example.com/export" } },
                { id: "gadgets", text: "Maintained acme/gadgets." },
              ],
            },
          },
        ],
      },
    ],
  });

  it("lists every other thread a button sends to, naming where, and leaves out the publishing thread's", () => {
    expect(messageTargets(parseView(view))).toEqual([
      { threadId: "thr_section1", where: 'experience, "Revise"' },
    ]);
  });
});

describe("an item shown in another thread", () => {
  const view = parseView(
    JSON.stringify({
      title: "Grant",
      sections: [
        {
          items: [
            { id: "need", title: "Need", thread: "thr_need01", draft: "d", actions: [{ type: "message", label: "Revise", text: "Revise {draft}", threadId: "thr_need01" }] },
            { id: "approach", title: "Approach", thread: "thr_approach01" },
            { id: "again", title: "Again", thread: "thr_need01" },
          ],
        },
      ],
    }),
  );

  it("names each thread the items show in once, and checks them with the buttons' targets", () => {
    expect(itemThreads(view)).toEqual(["thr_need01", "thr_approach01"]);
    expect(messageTargets(view).slice(0, 2)).toEqual([
      { threadId: "thr_need01", where: "need, thread" },
      { threadId: "thr_need01", where: 'need, "Revise"' },
    ]);
  });

  it("opens an item worked in another thread there", () => {
    const need = find(view, "need");
    expect(threadElsewhere(need, "thr_other")).toBe("thr_need01");
    expect(threadElsewhere(need, "thr_need01")).toBeNull();
    expect(threadElsewhere(find(parseView(JSON.stringify({ title: "T", sections: [{ items: [{ id: "a", title: "A" }] }] })), "a"), "thr_x")).toBeNull();
  });

  it("refuses one in a list view", () => {
    const list = JSON.stringify({ title: "T", layout: "list", sections: [{ items: [{ id: "a", title: "A", thread: "thr_a" }] }] });
    expect(() => parseView(list)).toThrow(/showing an item in another thread needs the "cards" layout/);
  });
});

describe("meter, related, and map", () => {
  const view = (extra: object = {}, need: object = {}) =>
    JSON.stringify({
      title: "Grant",
      sections: [
        {
          items: [
            { id: "summary", title: "Summary", meter: { value: 48, max: 50, unit: "words" }, status: { label: "Complete", tone: "success", complete: true } },
            {
              id: "need",
              title: "Need",
              meter: { value: 220, max: 200, unit: "words" },
              status: { label: "In progress", tone: "warning" },
              related: {
                title: "From the release notes",
                entries: [
                  { id: "security-queue", text: "38 security reports wait on triage.", detail: "Matches: maintenance burden", action: { type: "link", label: "Open", url: "https://example.com/queue" } },
                  { id: "downloads", text: "Downloads grew 40% this year.", badge: { label: "Used", tone: "success" } },
                ],
              },
              ...need,
            },
            { id: "team", title: "Team", meter: { value: 0, max: 150, unit: "words" } },
          ],
        },
      ],
      ...extra,
    });

  it("fills in a status, a meter's unit and the related list's title", () => {
    const [summary, need] = parseView(view()).sections[0]!.items;
    expect(summary!.status).toEqual({ label: "Complete", tone: "success", complete: true });
    expect(need!.status).toEqual({ label: "In progress", tone: "warning", complete: false });
    expect(need!.meter).toEqual({ value: 220, max: 200, unit: "words" });
    expect(parseView(view({}, { meter: { value: 1, max: 2 } })).sections[0]!.items[1]!.meter).toEqual({ value: 1, max: 2, unit: "" });
    expect(parseView(view({}, { related: { entries: [{ id: "a", text: "A" }] } })).sections[0]!.items[1]!.related!.title).toBe("Related");
  });

  it("refuses a related entry whose button needs the item's draft or note, or repeats an id", () => {
    const entry = (action: object) => ({ related: { entries: [{ id: "a", text: "A", action }] } });
    expect(() => parseView(view({}, { draft: "d", ...entry({ type: "message", label: "Add", text: "Add {draft}" }) }))).toThrow(/related\.entries\.0\.action: a related entry's button/);
    expect(() => parseView(view({}, { related: { entries: [{ id: "a", text: "A" }, { id: "a", text: "B" }] } }))).toThrow(/duplicate related entry id "a"/);
  });

  it("lays out a map from item ids, and names an id it does not have or has twice", () => {
    const map = { pages: [{ label: "Page 1", columns: [["summary", "need"]] }, { label: "Page 2", columns: [["team"]] }] };
    expect(parseView(view({ map })).map!.pages).toHaveLength(2);
    expect(() => parseView(view({ map: { pages: [{ label: "P", columns: [["nope"]] }] } }))).toThrow(/map\.pages\.0\.columns\.0\.0: no item "nope"/);
    expect(() => parseView(view({ map: { pages: [{ label: "P", columns: [["need"], ["need"]] }] } }))).toThrow(/map\.pages\.0\.columns\.1\.0: "need" is on the map twice/);
    expect(() => parseView(view({ layout: "list", map }))).toThrow(/a map needs the "cards" layout/);
  });
});

describe("review round 1: schema rules", () => {
  const view = (extra: Record<string, unknown>, layout = "cards") =>
    JSON.stringify({ title: "T", layout, sections: [{ items: [{ id: "a", title: "A", ...extra }] }] });
  const question = { fields: [{ id: "f", label: "F", type: "single", options: ["x", "y"] }] };

  it("a question inside a list layout is rejected, naming the item", () => {
    expect(() => parseView(view({ question }, "list"))).toThrow(/sections\.0\.items\.0\.question: item "a" asks a question, and a "list" layout cannot draw one; use the "cards" layout/);
    expect(() => parseView(view({ question }))).not.toThrow();
  });

  it("an item with a question is never quiet", () => {
    const parsed = parseView(view({ question }));
    expect(isQuiet({ ...parsed, layout: "list" }, parsed.sections[0]!.items[0]!)).toBe(false);
  });

  it("a related entry may carry a link but no other button", () => {
    const entry = (action: unknown) => ({ related: { entries: [{ id: "r", text: "R", action }] } });
    expect(() => parseView(view(entry({ type: "link", label: "Open", url: "https://example.com/x" })))).not.toThrow();
    expect(() => parseView(view(entry({ type: "message", label: "Add", text: "add" })))).toThrow(
      /sections\.0\.items\.0\.related\.entries\.0\.action: related entry "r" has a "message" button; only a link can be drawn there/,
    );
  });

  it("urls are http or https only", () => {
    expect(() => parseView(view({ url: "javascript:alert(1)" }))).toThrow(/url/);
    expect(() => parseView(view({ url: "https://example.com/a" }))).not.toThrow();
    expect(() => parseView(view({ actions: [{ type: "link", label: "Go", url: "javascript:alert(1)" }] }))).toThrow(/url/);
    expect(() => parseView(view({ actions: [{ type: "link", label: "Go", url: "data:text/html,x" }] }))).toThrow(/url/);
  });
});
