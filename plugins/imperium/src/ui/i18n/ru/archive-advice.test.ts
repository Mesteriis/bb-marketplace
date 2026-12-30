// T1560: совет отправить тред в архив называет сначала остановку и цену: BB удалит папку треда с незакоммиченным.
import { describe, expect, it } from "vitest";
import { APPLICATION_RU as application } from "./application.ts";
import { UI_S1_RU as s1 } from "./ui-s1.ts";

const ADVICE = [
  s1["s1.step.reason.previous_thread_alive"], s1["s1.step.reason.previous_thread_refused"], s1["s1.step.reason.previous_thread_unread"],
  s1["s1.stop.requested"], s1["s1.stop.refused"], s1["s1.previous.working"], application["error.project_busy"],
];

describe("совет отправить тред в архив", () => {
  it.each(ADVICE)("сначала остановить, цена названа: %s", (text) => {
    const words = text.toLowerCase();
    expect(words).toContain("архив");
    expect(words.indexOf("останови")).toBeGreaterThan(-1);
    expect(words.indexOf("останови")).toBeLessThan(words.indexOf("архив"));
    expect(words).toContain("незакоммиченн");
  });
});
