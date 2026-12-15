// @vitest-environment jsdom
import { expect, test } from "vitest";
import { captureHistoryScroll } from "../src/ui/history-scroll.ts";

test("locates a deep visible anchor without measuring every preceding message", () => {
  const list = document.createElement("ol");
  list.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
  let reads = 0;
  for (let i = 0; i < 1024; i++) {
    const row = document.createElement("li");
    row.dataset.messageId = String(i);
    row.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(0, i * 50 - 50020, 400, 50);
    };
    list.append(row);
  }
  expect(captureHistoryScroll(list, "keep", new Set(["1001"]))).toMatchObject({ rowId: "1002", rowOffset: 80 });
  expect(reads).toBeLessThan(20);
});
