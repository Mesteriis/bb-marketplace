import { describe, expect, it } from "vitest";
import { createJiraClient, JIRA_RESPONSE_MAX_BYTES, type FetchLike } from "./jira.ts";

const AUTH = { edition: "cloud" as const, baseUrl: "https://example.atlassian.net", authHeader: "Bearer synthetic" };

function nested(depth: number): unknown {
  let node: unknown = { type: "text", text: "deep" };
  for (let i = 0; i < depth; i += 1) node = { type: "paragraph", content: [node] };
  return { type: "doc", content: [node] };
}

describe("Jira response bounds", () => {
  it("survives a 100000-level nested ADF comment without throwing", async () => {
    // JSON.stringify itself overflows at this depth, so the text is built by hand.
    const depth = 100_000;
    const adf = '{"type":"paragraph","content":['.repeat(depth) + '{"type":"text","text":"deep"}' + "]}".repeat(depth);
    const commentText = '{"total":1,"comments":[{"id":"c1","author":{"displayName":"A"},"created":"2026-12-01T00:00:00.000+0000","body":' + adf + "}]}";
    const fetchFn: FetchLike = async (url) => new Response(url.includes("/comment") ? commentText : '{"key":"B-1","fields":{"summary":"S"}}');
    const details = await createJiraClient(AUTH, fetchFn).getIssueDetails("B-1");
    expect(details.comments).toHaveLength(1);
    expect(details.comments[0]!.body).not.toContain("deep");
  });

  it("keeps text within the depth limit", async () => {
    const fetchFn: FetchLike = async (url) =>
      new Response(JSON.stringify(url.includes("/comment")
        ? { total: 1, comments: [{ id: "c1", author: { displayName: "A" }, created: "2026-12-01T00:00:00.000+0000", body: nested(10) }] }
        : { key: "B-1", fields: { summary: "S" } }));
    const details = await createJiraClient(AUTH, fetchFn).getIssueDetails("B-1");
    expect(details.comments[0]!.body).toBe("deep");
  });

  it("refuses a body larger than the limit announced by Content-Length", async () => {
    const fetchFn: FetchLike = async () => new Response("{}", { headers: { "Content-Length": String(JIRA_RESPONSE_MAX_BYTES + 1) } });
    await expect(createJiraClient(AUTH, fetchFn).myself()).rejects.toMatchObject({ kind: "too_large" });
  });

  it("refuses a streamed body that grows past the limit and cancels the stream", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 100) controller.close();
        else { sent += 1; controller.enqueue(chunk); }
      },
      cancel() { cancelled = true; },
    });
    const fetchFn: FetchLike = async () => new Response(body);
    await expect(createJiraClient(AUTH, fetchFn).myself()).rejects.toMatchObject({ kind: "too_large" });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(20);
  });

  it("still reads a normal body", async () => {
    const fetchFn: FetchLike = async () => new Response(JSON.stringify({ displayName: "Ann" }));
    expect(await createJiraClient(AUTH, fetchFn).myself()).toBe("Ann");
  });
});
