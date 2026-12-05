// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WriteApproval } from "./write-approval.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const payload = { kind: "jira_comment", draftId: "d1", hash: "a".repeat(64), issueKey: "B-1", taskTitle: "Fix login", body: "Retest on staging\nthen close" };

describe("write approval form", () => {
  it("shows the exact text and answers with the draft id and hash on approval", async () => {
    const submit = vi.fn(async () => {});
    render(<WriteApproval payload={payload} submit={submit} cancel={async () => {}} />);
    expect(screen.getByLabelText("Comment text").textContent).toBe("Retest on staging\nthen close");
    expect(document.body.textContent).toContain("Post this comment to B-1 Fix login?");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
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
    expect((screen.getByRole("button", { name: "Post comment" }) as HTMLButtonElement).disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it("a double click submits once", async () => {
    const submit = vi.fn(() => new Promise<void>(() => {}));
    render(<WriteApproval payload={payload} submit={submit} cancel={async () => {}} />);
    const button = screen.getByRole("button", { name: "Post comment" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });

  it("shows hostile text as text", () => {
    render(<WriteApproval payload={{ ...payload, body: "<img src=x onerror=alert(1)>" }} submit={async () => {}} cancel={async () => {}} />);
    expect(screen.getByLabelText("Comment text").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });
});
