// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WriteApproval } from "./write-approval.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const payload = { kind: "jira_comment", draftId: "d1", hash: "a".repeat(64), target: "B-1", taskTitle: "Fix login", headline: "Post this comment to Jira", body: "Retest on staging\nthen close" };

describe("write approval form", () => {
  it("shows dates, targets, exact comments, durations and a total before one batch decision", async () => {
    const submit = vi.fn(async () => {});
    const rows = [
      { target: "B-1", taskTitle: "Fix login", startedAtIso: "2025-11-03T12:05:00+01:00", durationSeconds: 1200, body: "Discuss\nplan" },
      { target: "B-2", taskTitle: "Test", startedAtIso: "2025-11-05T07:18:00Z", durationSeconds: 2410, body: "Check" },
    ];
    render(<WriteApproval payload={{ kind: "worklog_batch", draftId: "one", hash: "b".repeat(64), rows }} submit={submit} cancel={async () => {}} />);
    expect(screen.getByText("Log 2 entries to Jira · 1 h 10 s")).toBeTruthy();
    const list = screen.getAllByRole("listitem");
    expect(list).toHaveLength(2);
    for (const text of ["B-1", "Fix login", "2025-11-03 12:05:00+01:00", "20 min", "Discuss\nplan"]) expect(list[0]!.textContent).toContain(text);
    for (const text of ["B-2", "Test", "2025-11-05 07:18:00Z", "40 min 10 s", "Check"]) expect(list[1]!.textContent).toContain(text);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve and send" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ draftId: "one", hash: "b".repeat(64) }));
  });

  it("shows the exact text and answers with the draft id and hash on approval", async () => {
    const submit = vi.fn(async () => {});
    render(<WriteApproval payload={payload} submit={submit} cancel={async () => {}} />);
    expect(screen.getByLabelText("Text to send").textContent).toBe("Retest on staging\nthen close");
    expect(document.body.textContent).toContain("Post this comment to Jira: B-1 Fix login");
    expect(screen.getByText("Approve Jira comment")).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve and send" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ draftId: "d1", hash: "a".repeat(64) }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("cancels without submitting", async () => {
    const submit = vi.fn(async () => {});
    const cancel = vi.fn(async () => {});
    render(<WriteApproval payload={payload} submit={submit} cancel={cancel} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(submit).not.toHaveBeenCalled();
  });

  it("refuses an invalid payload: nothing to approve", () => {
    const submit = vi.fn(async () => {});
    render(<WriteApproval payload={{ ...payload, hash: "short" }} submit={submit} cancel={async () => {}} />);
    expect(screen.getByRole("alert").textContent).toBe("This approval request is invalid.");
    expect((screen.getByRole("button", { name: "Approve and send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it("a double click submits once", async () => {
    const submit = vi.fn(() => new Promise<void>(() => {}));
    render(<WriteApproval payload={payload} submit={submit} cancel={async () => {}} />);
    const button = screen.getByRole("button", { name: "Approve and send" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });

  it("shows hostile text as text", () => {
    render(<WriteApproval payload={{ ...payload, body: "<img src=x onerror=alert(1)>" }} submit={async () => {}} cancel={async () => {}} />);
    expect(screen.getByLabelText("Text to send").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows a time log with its headline and a placeholder for an empty comment", () => {
    render(<WriteApproval payload={{ kind: "worklog", draftId: "e1", hash: "b".repeat(64), target: "Local task", taskTitle: "Investigate", headline: "Log 30 min", body: "" }} submit={async () => {}} cancel={async () => {}} />);
    expect(screen.getByText("Approve time log")).toBeTruthy();
    expect(document.body.textContent).toContain("Log 30 min: Local task Investigate");
    expect(screen.getByLabelText("Text to send").textContent).toBe("(no comment)");
  });
});
