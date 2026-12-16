import { describe, expect, it } from "vitest";
import { NEW_THREAD_RULES, newAgentPrompt, oldAgentPrompt } from "../../src/core/prompts.ts";

const withHandoff = newAgentPrompt({
  handoffPath: "/s/old/handoff.md",
  digestPath: null,
  oldStorageRoot: "/s/old",
  oldThreadTitle: "t",
});
const fallback = newAgentPrompt({
  handoffPath: null,
  digestPath: "/s/old/thread-health/digest.md",
  oldStorageRoot: "/s/old",
  oldThreadTitle: "t",
});

describe("newAgentPrompt", () => {
  it("asks to write the handoff only on the fallback route", () => {
    expect(withHandoff).toContain("/s/old/handoff.md");
    expect(withHandoff).not.toContain("digest.md");
    expect(fallback).toContain("/s/old/thread-health/digest.md");
    expect(fallback).toContain("handoff.md");
    expect(fallback).toContain("ничего не добавляя от себя");
  });

  it("carries every rule and the manifest format on both routes", () => {
    for (const prompt of [withHandoff, fallback]) {
      for (const rule of NEW_THREAD_RULES) expect(prompt).toContain(rule);
      expect(prompt).toContain("handoff-copied.json");
      expect(prompt).toContain("sha256");
      expect(prompt).toContain('{"copied":[{"from","to","bytes","sha256"}],"skipped":[{"path","bytes"}]}');
      expect(prompt).toContain("2 ГБ");
      expect(prompt).toContain("$BB_THREAD_STORAGE");
      expect(prompt).toContain("только для чтения");
      expect(prompt).toContain("/s/old");
    }
  });

  it("names the old thread and requires the manifest even when nothing is copied", () => {
    const prompt = newAgentPrompt({
      handoffPath: "/s/old/handoff.md",
      digestPath: null,
      oldStorageRoot: "/s/old",
      oldThreadTitle: "Старая задача",
    });
    expect(prompt).toContain("«Старая задача»");
    expect(prompt).toContain("пустыми массивами");
  });

  it("relies on the old storage alone when neither path is given", () => {
    const prompt = newAgentPrompt({
      handoffPath: null,
      digestPath: null,
      oldStorageRoot: "/s/old",
      oldThreadTitle: "t",
    });
    expect(prompt).toContain("/s/old");
    expect(prompt).not.toContain("digest.md");
    expect(prompt).toContain("handoff.md");
  });
});

describe("oldAgentPrompt", () => {
  const prompt = oldAgentPrompt({ handoffPath: "/s/old/handoff.md" });
  it("names the file, the sections and the ban on continuing the work", () => {
    expect(prompt).toContain("/s/old/handoff.md");
    expect(prompt).toContain("Файлы для переноса");
    expect(prompt).toContain("Не продолжай");
  });
  it("forbids binary content and invented facts", () => {
    expect(prompt).toContain("base64");
    expect(prompt).toContain("которых нет в треде");
  });
});

describe("NEW_THREAD_RULES", () => {
  it("has exactly four rules", () => {
    expect(NEW_THREAD_RULES).toHaveLength(4);
  });
});
