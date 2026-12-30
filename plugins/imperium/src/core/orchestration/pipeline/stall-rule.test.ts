import { describe, expect, it } from "vitest";
import { stallReason, type StallFacts } from "./stall-rule.ts";

const idle: StallFacts = { state: "running", working: false, timedWait: false, checking: false,
  liveOutside: false, hasQuestion: false, queued: false, mainHeld: false };

describe("пятиминутный простой заявки", () => {
  it.each([
    [{}, 299_999, null],
    [{}, 300_000, "no_progress"],
    [{}, 540_000, "no_progress"],
    [{ state: "paused" }, 540_000, null],
    [{ state: "waiting_owner" }, 540_000, null],
    [{ state: "stopped" }, 540_000, null],
    [{ state: "done" }, 540_000, null],
    [{ working: true }, 540_000, null],
    [{ timedWait: true }, 540_000, null],
    [{ checking: true }, 540_000, null],
    [{ hasQuestion: true }, 540_000, null],
    [{ queued: true, liveOutside: true }, 540_000, null],
    [{ queued: true }, 540_000, "seat_without_turn"],
    [{ mainHeld: true }, 540_000, "main_not_ready"],
  ] as const)("снимок %j, прошло %i мс", (over, age, expected) => {
    expect(stallReason({ ...idle, ...over }, age)).toBe(expected);
  });
});
