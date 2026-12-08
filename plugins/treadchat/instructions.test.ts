import { describe, expect, it } from "vitest";
import { ACTIONS, COMPONENTS } from "./core/catalog";
import {
  collectLoads,
  compile,
  dataKey,
  evaluate,
  formatDiagnostics,
  initialState,
  type LoadedData,
} from "./core";
import {
  AGENT_INSTRUCTIONS,
  AGENT_INSTRUCTIONS_WEB_OFF,
  assertInstructionLimit,
  CODE_WORK_INSTRUCTIONS,
  UI_REFERENCE,
  UI_REFERENCE_MORE,
  WEB_LOOKUPS_OFF,
} from "./instructions";

describe("agent instructions", () => {
  it("rejects oversized rendered text with the editable source filename", () => {
    expect(() => assertInstructionLimit("inline-ui", "x".repeat(32768), 32768)).not.toThrow();
    expect(() => assertInstructionLimit("inline-ui", "x".repeat(32769), 32768)).toThrow(
      "instructions/inline-ui.md renders 32769 characters; BB allows 32768",
    );
  });
  // BB refuses a tool whose instructions pass 4096 characters (the plugin then
  // fails to load) and truncates the configure and contributed sections past 32768.
  it("fit BB's per-section caps", () => {
    expect(AGENT_INSTRUCTIONS.length).toBeLessThanOrEqual(32768);
    expect(AGENT_INSTRUCTIONS_WEB_OFF.length).toBeLessThanOrEqual(32768);
    expect(CODE_WORK_INSTRUCTIONS.length).toBeLessThanOrEqual(32768);
    expect(UI_REFERENCE.length).toBeLessThanOrEqual(4096);
    expect(UI_REFERENCE_MORE.length).toBeLessThanOrEqual(4096);
  });

  // A replace that silently matches nothing would keep teaching Map while lookups are off.
  it("swap the Map example for the off note while web lookups are off", () => {
    expect(AGENT_INSTRUCTIONS_WEB_OFF).toContain(WEB_LOOKUPS_OFF);
    expect(AGENT_INSTRUCTIONS_WEB_OFF).not.toContain("Map(");
  });

  // The Evidence group's signatures ride on the code-work section, which every session that gets the references also gets.
  it("list every offered component and action the parser accepts", () => {
    const reference = `${UI_REFERENCE}\n${UI_REFERENCE_MORE}\n${CODE_WORK_INSTRUCTIONS}`;
    const offered = Object.entries(COMPONENTS).filter(([, spec]) => !("hidden" in spec)).map(([name]) => name);
    for (const name of [...offered, ...Object.keys(ACTIONS)]) {
      expect(reference, name).toContain(`${name}(`);
    }
  });

  it("carry examples that compile and render without errors", () => {
    const examples = [
      ...`${AGENT_INSTRUCTIONS}\n${CODE_WORK_INSTRUCTIONS}`.matchAll(/```ui\n([\s\S]*?)\n```/g),
    ].map((match) => match[1]);
    expect(examples.length).toBeGreaterThan(3);
    for (const example of examples) {
      const compiled = compile(example);
      expect(formatDiagnostics(compiled.diagnostics), example).toBe("");
      const program = compiled.program!;
      // Example paths are illustrative: each Load reads as an empty report.
      const data = new Map<string, LoadedData>(
        collectLoads(program).map((request) => [dataKey(request), { ok: true, value: [] }]),
      );
      const { diagnostics } = evaluate(program, initialState(program, data), data);
      expect(diagnostics, example).toEqual([]);
    }
  });

  it("no \"or\" between two component names in the pick list", () => {
    const lines = AGENT_INSTRUCTIONS.split("\n").filter((line) => line.startsWith("- "));
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) expect(line).not.toMatch(/\b[A-Z][A-Za-z]+ or [A-Z][A-Za-z]+\b/);
  });

  it("send questions to the zone", () => {
    expect(AGENT_INSTRUCTIONS).toContain("ask_owner");
    expect(AGENT_INSTRUCTIONS).toContain(
      "Never ask through a form or buttons in the reply, and never through a provider's own question dialog.",
    );
  });

  it("asks every question through the zone, even yes/no, and never ends a reply on one", () => {
    expect(AGENT_INSTRUCTIONS).toContain("every question to the owner goes through ask_owner, even a yes/no");
    expect(AGENT_INSTRUCTIONS).toContain("Never end a reply with a question in text");
    expect(AGENT_INSTRUCTIONS).not.toMatch(/ask in (the )?(reply|text)|you may ask in text|ask in prose/i);
  });

  it("name Acceptance once in the handoff and never Steps", () => {
    expect(CODE_WORK_INSTRUCTIONS).toContain("Acceptance");
    expect(CODE_WORK_INSTRUCTIONS).not.toContain("Steps(");
  });

  it("show no hidden component by name in a call", () => {
    const hidden = Object.entries(COMPONENTS).filter(([, spec]) => "hidden" in spec).map(([name]) => name);
    const text = `${AGENT_INSTRUCTIONS}\n${CODE_WORK_INSTRUCTIONS}`;
    for (const name of hidden) expect(text, name).not.toMatch(new RegExp(`\\b${name}\\(`));
  });

  it("zone rule names wait", () => {
    expect(AGENT_INSTRUCTIONS).toContain(
      "Set wait only when you cannot continue without the answer; otherwise publish without wait and carry on.",
    );
  });
});
