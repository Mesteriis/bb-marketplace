// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ForumTopics } from "../src/ui/forum-topics.tsx";
import { useViewedChat } from "../src/ui/viewed-chat.ts";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

test("reports the focused conversation and its topic every ten seconds", () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const report = vi.fn();
  const view = renderHook(() => useViewedChat("-42", report, 17));
  expect(report.mock.calls).toEqual([[expect.any(String), "-42", 17]]);
  vi.advanceTimersByTime(9_999);
  expect(report).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(report).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(report.mock.calls.at(-1)).toEqual([expect.any(String), null, undefined]);
});

test("an open forum topic reports the pair of chat and topic", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const report = vi.fn();
  const topic = { id: 17, name: "Fixture topic", closed: false };
  const view = render(<ForumTopics chatId="-42" topics={[topic]} initialTopic={topic} loadForumTopics={async () => [topic]}
    loadTopicHistory={async () => ({ messages: [], before: null })} sendTopicText={undefined} loadPhoto={undefined}
    saveDocument={undefined} close={() => {}} setViewedChat={report} />);
  await screen.findByText("Fixture topic", undefined, { timeout: 3000 }).catch(() => screen.getAllByText("Fixture topic"));
  expect(report).toHaveBeenCalledWith(expect.any(String), "-42", 17);
  view.unmount();
});
