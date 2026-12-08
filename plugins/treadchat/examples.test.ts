import { describe, expect, it } from "vitest";
import { COMPONENTS, type ComponentName } from "./core/catalog";
import { listGallery, readGallerySpec } from "./data-source";
import { examplesOf, examplesReport } from "./examples";

const hidden = (Object.keys(COMPONENTS) as ComponentName[]).filter((name) => (COMPONENTS[name] as { hidden?: true }).hidden === true);
const offered = (Object.keys(COMPONENTS) as ComponentName[]).filter((name) => !hidden.includes(name));

describe("ui_examples keeps hidden components out", () => {
  it("knows the hidden components", () => {
    expect(hidden.length).toBe(16);
  });

  it("refuses a hidden component and points at ask_owner", async () => {
    for (const name of hidden) {
      const report = await examplesReport([name]);
      expect(report.ok, name).toBe(false);
      expect(report.text, name).toBe(`${name}: not offered; use ask_owner for questions.`);
    }
  });

  it("an offered component next to a hidden one is still answered", async () => {
    const report = await examplesReport(["Form", "Card"]);
    expect(report.ok).toBe(false);
    expect(report.text).toContain("Form: not offered");
    expect(report.text).toContain("## Card(");
  });

  it("no example reachable through it calls a hidden component", async () => {
    const names = await listGallery();
    const offenders: string[] = [];
    for (const component of offered) {
      for (const file of examplesOf(names, component).slice(0, 3)) {
        const source = await readGallerySpec(file);
        for (const name of hidden) if (new RegExp(`\\b${name}\\(`).test(source)) offenders.push(`${file}: ${name}(`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("what the tool returns for an offered component has no hidden call either", async () => {
    const report = await examplesReport(offered);
    for (const name of hidden) expect(report.text, name).not.toMatch(new RegExp(`\\b${name}\\(`));
  });
});
