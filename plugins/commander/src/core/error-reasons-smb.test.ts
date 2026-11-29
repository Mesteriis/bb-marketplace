import { describe, expect, it } from "vitest";
import { registerAgentTools } from "../adapters/bb/agent-tools.ts";
import { publicError } from "../adapters/bb/rpc-handlers.ts";
import { archiveReasonText } from "../ui/archive-text.ts";
import { AGENT_REASON_TEXT, CommanderError, CommanderErrorShape, type ErrorCode, type ErrorReason } from "./errors.ts";

// The stage-2b SMB pairs: code, reason, the owner's line (Russian), the RPC class, the agent's text.
const PAIRS = [
  ["unsupported", "smb1", "Сервер отвечает только по SMB 1 — он не поддерживается (нужен SMB 3.0 и новее)", "invalid", "The server does not support SMB 3"],
  ["unsupported", "name_not_representable", "Имя содержит одиночный суррогат UTF-16: открыть, прочитать, переименовать или удалить его нельзя (в списке оно видно)", "invalid", "The name cannot be used for this operation"],
  ["connection_failed", "signature_required", "Ответ сервера без подписи SMB: соединение отклонено", "invalid", "The server response was not signed"],
  ["consent_required", "encryption_consent", "Шифрование «если возможно» требует вашего согласия в профиле", "forbidden", "The profile needs the owner's consent"],
] as const;

describe.each(PAIRS)("%s/%s", (code, reason, owner, rpcClass, agent) => {
  it("is a valid pair of the wire shape, and only under its own code", () => {
    expect(CommanderErrorShape.safeParse({ code, message: "x", retryable: false, reason }).success).toBe(true);
    for (const other of ["internal", "invalid_path", "not_found", "auth_failed", "limit_exceeded"] as const) {
      expect(CommanderErrorShape.safeParse({ code: other, message: "x", retryable: false, reason }).success).toBe(false);
    }
    // And no other of the four codes taken by this pair.
    const foreign = PAIRS.map(([c]) => c).filter((c) => c !== code)[0] as ErrorCode;
    expect(CommanderErrorShape.safeParse({ code: foreign, message: "x", retryable: false, reason }).success).toBe(false);
  });
  it("has the owner's line, the RPC class and the agent's text, none of which names an address, a path or a name", () => {
    expect(archiveReasonText(code, reason)).toBe(owner);
    const refused = publicError(new CommanderError(code as ErrorCode, "internal detail nas.example.test /secret/path", false, reason as ErrorReason));
    expect(refused.code).toBe(rpcClass);
    expect(AGENT_REASON_TEXT[`${code}/${reason}`]).toBe(agent);
    expect(agent).not.toMatch(/[/\\]|example|\d+\.\d+/);
  });
  it("reaches an agent as that text, never as the host's own message", async () => {
    const tools = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: { text: string }[] }>>();
    registerAgentTools({ registerTool: (tool: { name: string; execute: never }) => tools.set(tool.name, tool.execute) } as never, {
      endpointsList: async () => { throw new CommanderError(code as ErrorCode, "nas.example.test /secret/path", false, reason as ErrorReason); },
    } as never);
    const result = await tools.get("commander_endpoints")!({}, { threadId: "thr_agent", projectId: "p", signal: new AbortController().signal });
    expect(JSON.parse(result.content[0].text)).toEqual({ code: rpcClass, message: agent });
  });
});

it("a pair that was not added is not a valid pair", () => {
  expect(CommanderErrorShape.safeParse({ code: "unsupported", message: "x", retryable: false, reason: "smb2" }).success).toBe(false);
});
