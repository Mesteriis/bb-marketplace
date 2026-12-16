import { describe, expect, it } from "vitest";
import { createSessionScanner } from "../../src/core/session-scan.ts";

const AUDIO = "data:audio/wav;base64,AAAA"; // 26 characters
const IMAGE = "data:image/png;base64,AAAAAA"; // 28 characters
const PDF = "data:application/pdf;base64,AA"; // 30 characters
const item = (output: unknown) =>
  JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", output } });
const ZERO = {
  totalBytes: 0,
  audio: { count: 0, bytes: 0 },
  image: { count: 0, bytes: 0 },
  other: { count: 0, bytes: 0 },
};

describe("createSessionScanner", () => {
  it("sums attachments by kind", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ type: "input_audio", audio_url: AUDIO }, { type: "input_image", image_url: IMAGE }]));
    expect(s.result()).toEqual({
      totalBytes: 54,
      audio: { count: 1, bytes: 26 },
      image: { count: 1, bytes: 28 },
      other: { count: 0, bytes: 0 },
    });
  });

  it("a compacted record replaces everything before it", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ audio_url: AUDIO }]));
    s.pushLine(item([{ audio_url: AUDIO }]));
    s.pushLine(
      JSON.stringify({
        type: "compacted",
        payload: { replacement_history: [{ type: "custom_tool_call_output", output: [{ audio_url: AUDIO }] }] },
      }),
    );
    s.pushLine(item([{ image_url: IMAGE }]));
    expect(s.result().totalBytes).toBe(54);
    expect(s.result().audio.count).toBe(1);
  });

  it("a compacted record without replacement_history resets to zero", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ audio_url: AUDIO }]));
    s.pushLine(JSON.stringify({ type: "compacted", payload: { message: "summary" } }));
    expect(s.result()).toEqual(ZERO);
  });

  it("ignores event_msg copies of the same output", () => {
    const s = createSessionScanner();
    s.pushLine(JSON.stringify({ type: "event_msg", payload: { output: [{ audio_url: AUDIO }] } }));
    expect(s.result().totalBytes).toBe(0);
  });

  it("skips a truncated last line", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ audio_url: AUDIO }]));
    s.pushLine(item([{ audio_url: AUDIO }]).slice(0, 40));
    expect(s.result().totalBytes).toBe(26);
  });

  it("counts unknown mime as other and plain text as nothing", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ file: PDF }, { text: "data: not base64" }]));
    expect(s.result()).toEqual({ ...ZERO, totalBytes: 30, other: { count: 1, bytes: 30 } });
  });

  it("is empty for an empty file", () => {
    expect(createSessionScanner().result()).toEqual(ZERO);
  });

  it("skips blank lines and JSON that is not an object", () => {
    const s = createSessionScanner();
    for (const line of ["", "   ", "42", '"x"', "null", JSON.stringify([AUDIO])]) s.pushLine(line);
    expect(s.result()).toEqual(ZERO);
  });

  it("detects the mime case-insensitively", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ a: "data:AUDIO/WAV;base64,AAAA" }]));
    expect(s.result().audio).toEqual({ count: 1, bytes: 26 });
  });

  it("counts string values but not object keys", () => {
    const s = createSessionScanner();
    s.pushLine(item({ [AUDIO]: "plain" }));
    expect(s.result()).toEqual(ZERO);
  });

  it("survives deeply nested JSON", () => {
    const depth = 50000;
    const nested = '{"a":'.repeat(depth) + JSON.stringify(AUDIO) + "}".repeat(depth);
    const s = createSessionScanner();
    s.pushLine(`{"type":"response_item","payload":${nested}}`);
    expect(s.result().audio).toEqual({ count: 1, bytes: 26 });
  });

  it("returns a fresh result and keeps working after result()", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ audio_url: AUDIO }]));
    const first = s.result();
    s.pushLine(item([{ image_url: IMAGE }]));
    expect(first.totalBytes).toBe(26);
    expect(s.result().totalBytes).toBe(54);
  });

  it("counts nothing for a data URL in the middle of a longer string", () => {
    const s = createSessionScanner();
    s.pushLine(item([{ type: "input_audio", audio_url: `see ${AUDIO} for the clip` }]));
    expect(s.result()).toEqual(ZERO);
  });
});
