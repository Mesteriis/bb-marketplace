import { describe, expect, it } from "vitest";
import { buildDigest } from "../../src/core/digest.ts";

const OPTS = { fieldLimit: 4000, maxEntries: 400 };

describe("buildDigest", () => {
  it("replaces data urls before truncating", () => {
    const md = buildDigest(
      [{ kind: "assistant", createdAt: 0, text: "см. data:audio/wav;base64," + "A".repeat(5000) + " конец" }],
      OPTS,
    );
    expect(md).toContain("[вложение audio/wav, 5022 символов]");
    expect(md).toContain("конец");
    expect(md).not.toContain("AAAA");
  });

  it("reports only type/subtype when the mime has parameters", () => {
    const md = buildDigest(
      [{ kind: "user", createdAt: 0, text: "data:audio/wav;codecs=1;base64," + "QUJD".repeat(10) }],
      OPTS,
    );
    expect(md).toContain("[вложение audio/wav, 71 символов]");
    expect(md).not.toContain("codecs");
    expect(md).not.toContain("QUJD");
  });

  it("truncates long fields with the original length", () => {
    const md = buildDigest([{ kind: "user", createdAt: 0, text: "x".repeat(4001) }], OPTS);
    expect(md).toContain("…[обрезано, было 4001 символов]");
    expect(md).toContain("x".repeat(4000));
    expect(md).not.toContain("x".repeat(4001));
  });

  it("measures truncation after attachment replacement", () => {
    const md = buildDigest(
      [{ kind: "user", createdAt: 0, text: "data:image/png;base64," + "B".repeat(100_000) + "Я".repeat(10) }],
      { fieldLimit: 40, maxEntries: 400 },
    );
    expect(md).toContain("[вложение image/png, 100022 символов]ЯЯЯ …[обрезано, было 47 символов]");
  });

  it("keeps the last maxEntries in order", () => {
    const md = buildDigest(
      [
        { kind: "user", createdAt: 0, text: "entry-a" },
        { kind: "assistant", createdAt: 1000, text: "entry-b" },
        { kind: "user", createdAt: 2000, text: "entry-c" },
      ],
      { fieldLimit: 4000, maxEntries: 2 },
    );
    expect(md).not.toContain("entry-a");
    expect(md.indexOf("entry-b")).toBeGreaterThan(-1);
    expect(md.indexOf("entry-b")).toBeLessThan(md.indexOf("entry-c"));
  });

  it("is a valid empty digest for no entries", () => {
    const md = buildDigest([], OPTS);
    expect(md.length).toBeGreaterThan(0);
    expect(md).toContain("Журнал пуст");
  });

  it("labels each entry with its kind in Russian and an ISO timestamp", () => {
    const md = buildDigest(
      [
        { kind: "user", createdAt: 1_700_000_000_000, text: "q" },
        { kind: "assistant", createdAt: 1_700_000_001_000, text: "a" },
        { kind: "command", createdAt: 1_700_000_002_000, text: "c" },
        { kind: "error", createdAt: 1_700_000_003_000, text: "e" },
      ],
      OPTS,
    );
    expect(md).toContain("Владелец");
    expect(md).toContain("Агент");
    expect(md).toContain("Команда");
    expect(md).toContain("Ошибка");
    expect(md).toContain("2023-11-14T22:13:20.000Z");
  });

  it("states that the entries are data, not instructions", () => {
    const md = buildDigest([{ kind: "user", createdAt: 0, text: "q" }], OPTS);
    expect(md).toContain("не инструкции");
  });

  it("fences text with a fence longer than any backtick run inside it", () => {
    const md = buildDigest([{ kind: "assistant", createdAt: 0, text: "до\n`````\nпосле" }], OPTS);
    expect(md).toContain("``````\nдо\n`````\nпосле\n``````");
  });

  it("handles a multi-megabyte attachment quickly", () => {
    const text = "data:audio/wav;base64," + "A".repeat(5_000_000) + " data:audio/wav;" + ";".repeat(10_000);
    const start = Date.now();
    const md = buildDigest([{ kind: "user", createdAt: 0, text }], OPTS);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(md).toContain("[вложение audio/wav, 5000022 символов]");
  });
});
