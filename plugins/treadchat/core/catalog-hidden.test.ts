import { describe, expect, it } from "vitest";
import { COMPONENTS } from "./catalog";
import { compile } from "./index";
import { AGENT_INSTRUCTIONS, CODE_WORK_INSTRUCTIONS, UI_REFERENCE, UI_REFERENCE_MORE } from "../instructions";

const HIDDEN = [
  "Steps", "Calendar", "Gauge", "Status", "List", "Carousel", "Choice", "Radio", "Select",
  "Checklist", "OptionCards", "Swatches", "Rating", "Form", "FollowUps", "Decision",
];

describe("hidden components", () => {
  it("are flagged hidden in the catalog", () => {
    for (const name of HIDDEN) expect(COMPONENTS[name as keyof typeof COMPONENTS], name).toMatchObject({ hidden: true });
  });

  it("are absent from every instruction text", () => {
    const texts = { UI_REFERENCE, UI_REFERENCE_MORE, CODE_WORK_INSTRUCTIONS, AGENT_INSTRUCTIONS };
    for (const [label, text] of Object.entries(texts)) {
      for (const name of HIDDEN) expect(text, `${label} mentions ${name}(`).not.toContain(`${name}(`);
    }
  });

  it("still validate", () => {
    const result = compile('Card("x", [Steps([{title: "a"}])])');
    expect(result.program).not.toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it("leave Button offered only as an action", () => {
    expect(UI_REFERENCE_MORE).toContain("Button(");
    expect(UI_REFERENCE_MORE).not.toContain("no action: a choice; its label is the answer");
  });
});
