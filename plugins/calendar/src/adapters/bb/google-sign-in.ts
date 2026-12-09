import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGoogleOAuthFlow, type createGoogleAuth } from "./google-auth.ts";

export function createGoogleSignIn(auth: ReturnType<typeof createGoogleAuth>, request: typeof fetch = fetch) {
  const oauth = createGoogleOAuthFlow(auth, request);
  const controller = new AbortController();
  const flows = new Map<string, { accountId: string; status: "pending" | "done" | "failed"; handling: boolean; server: Server; timer: ReturnType<typeof setTimeout> }>();
  return {
    async start(input: { accountId: string; clientId: string; clientSecret: string }) {
      controller.signal.throwIfAborted();
      let flowId = "";
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (req.method !== "GET" || url.pathname !== "/" || !flowId) { res.writeHead(404).end(); return; }
        const flow = flows.get(flowId);
        if (!flow || flow.status !== "pending" || flow.handling) { res.writeHead(400).end(); return; }
        flow.handling = true;
        const state = url.searchParams.get("state") ?? ""; const code = url.searchParams.get("code") ?? "";
        void oauth.complete(flowId, state, code, controller.signal).then(() => { flow.status = "done"; }, () => { flow.status = "failed"; }).finally(() => { clearTimeout(flow.timer); server.close(); });
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end("Можно закрыть эту страницу и вернуться в BB.");
      });
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      try {
        const started = oauth.start({ ...input, redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
        flowId = started.flowId;
        const timer = setTimeout(() => { const flow = flows.get(flowId); if (flow) flow.status = "failed"; server.close(); }, 600_000);
        timer.unref(); flows.set(flowId, { accountId: input.accountId, status: "pending", handling: false, server, timer });
        return started;
      } catch (error) { server.close(); throw error; }
    },
    status(flowId: string) { return flows.get(flowId)?.status ?? "failed"; },
    accountId(flowId: string) { const flow = flows.get(flowId); return flow?.status === "done" ? flow.accountId : null; },
    async dispose() { controller.abort(); oauth.dispose(); const closing = [...flows.values()].map((flow) => { clearTimeout(flow.timer); flow.status = "failed"; return new Promise<void>((resolve) => flow.server.close(() => resolve())); }); await Promise.all(closing); flows.clear(); },
  };
}
