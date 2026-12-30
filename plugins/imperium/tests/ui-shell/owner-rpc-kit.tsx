// P4-01c, T1558: подставной RPC панели — тот же вызов `call(method, input)`, что даёт `useRpc()`. Команды идут без подписи;
// приёмку в режиме фразы доказательство проверяют настоящие функции ядра на криптографии node:crypto.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, vi } from "vitest";
import { createEnv, verifierDeps } from "../support/assurance-kit.ts";
import { nodeOwnerCrypto } from "../support/node-owner-crypto.ts";
import { ownerChannel } from "../support/ops-kit.ts";
import { OWNER_KDF } from "../../src/core/application/assurance/crypto-port.ts";
import { derivePhraseKey, verifyOwnerProof, type OwnerProof } from "../../src/core/application/assurance/owner-proof.ts";
import { ownerSessionContext } from "../../src/core/application/assurance/owner-session.ts";
import { giveOwnerKey } from "../support/owner-key.ts";
import { operationError } from "../../src/core/application/errors.ts";
import { OPERATION_ACTIONS } from "../../src/core/application/ops/operation-actions.ts";
import { failed, type Result } from "../../src/core/application/result.ts";

export const SERVER = { cluster: "instance-7", node: "node-7" };
export const SALT = "00112233445566778899aabbccddeeff";

export interface Call {
  readonly method: string;
  readonly input: Record<string, unknown>;
}
type Override = (input: Record<string, unknown>) => unknown;

export const ok = (): Result => ({ status: "ok", entity_refs: [], event_id: "e1" });
export const denied = (reason: string, params: Record<string, string> = {}, retryable = false): Result =>
  failed("rejected", operationError("permission_denied", { ...params, reason }, { retryable }));
export const conflict = (): Result => failed("conflict", operationError("rev_conflict", { expected: 3, actual: 4 }, { retryable: true }));

export function createPanel(options: { readonly configured?: boolean } = {}) {
  const env = createEnv();
  const owners = ownerChannel();
  const phrase = "кот семь";
  const deps = { ...verifierDeps(env), crypto: nodeOwnerCrypto, clusterId: SERVER.cluster, nodeId: SERVER.node, boundary: owners.boundary };
  if (options.configured !== false) {
    const kdf = { salt: SALT, ...OWNER_KDF };
    const key = derivePhraseKey(nodeOwnerCrypto, phrase, kdf);
    if (!key.ok) throw new Error(key.code);
    giveOwnerKey(env.uow, key.key.public_key, kdf, Date.now());
  }
  /** Всё, что панель прислала: тело проходит JSON, как через хост. */
  const calls: Call[] = [];
  const overrides = new Map<string, Override[]>();

  /** Спрашивают только приёмку, и только в режиме фразы (D1204); окно Mac подставной сервер не изображает. */
  const command = (method: string, input: Record<string, unknown>): Result => {
    if (method !== "task.accept" || api.confirm !== "phrase") return ok();
    const { owner_proof, ...sent } = input;
    if (owner_proof === undefined) return denied("confirmation_required", { method: "phrase" });
    const envelope = {
      ...(sent as { command_id: string; scope: object; payload: unknown; expected_rev?: number }), name: method, issued_at: Date.now(),
      correlation_id: "c2", actor: { kind: "user", id: "owner", via: "ui", assurance: "A0" } as const,
    };
    const checked = verifyOwnerProof(deps, owner_proof as OwnerProof, envelope, OPERATION_ACTIONS["task.accept"]!, Date.now());
    return checked.ok ? ok() : denied(checked.code);
  };

  const serve = (method: string, input: Record<string, unknown>): unknown => {
    if (method === "owner.session.context") return { ...ownerSessionContext(deps, { evidence: owners.panel(), now: Date.now() }), confirm: api.confirm };
    if (method === "owner.confirm.read") return { ok: true, mode: api.confirm, has_phrase: options.configured !== false, system: { available: true } };
    return command(method, input);
  };

  const rpc = {
    call: async (method: string, input?: unknown): Promise<unknown> => {
      const body = JSON.parse(JSON.stringify(input ?? {})) as Record<string, unknown>;
      calls.push({ method, input: body });
      const next = overrides.get(method)?.shift();
      return next === undefined ? serve(method, body) : next(body);
    },
  };
  const api = {
    /** Режим подтверждения приёмки на сервере. */
    confirm: "none" as "none" | "phrase" | "touchid",
    rpc, calls, phrase,
    /** Следующий вызов метода отвечает так (один раз). Бросок — потерянный ответ. */
    next(method: string, answer: Override) {
      overrides.set(method, [...(overrides.get(method) ?? []), answer]);
    },
    of: (method: string) => calls.filter((call) => call.method === method).map((call) => call.input),
    /** Всё отправленное одной строкой — для поиска фразы. */
    wire: () => JSON.stringify(calls),
  };
  return api;
}

export type Panel = ReturnType<typeof createPanel>;

const roots: (() => void)[] = [];
export function mount(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let mounted = true;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
    host.remove();
  };
  act(() => root.render(node));
  roots.push(unmount);
  return { host, unmount, rerender: (next: ReactNode) => act(() => root.render(next)) };
}
export const unmountAll = () => roots.splice(0).forEach((unmount) => unmount());

export const testid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const buttonNamed = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label);
export const click = (element: HTMLElement | null | undefined) => act(async () => element!.click());
/** Кнопку в свёрнутой правой панели владелец нажимает, развернув её. */
export async function showPaneOf(where: ParentNode | null) {
  const pane = testid("right-pane");
  if (where === pane && pane?.querySelector("[data-part=content][hidden]")) await click(pane.querySelector<HTMLElement>("[data-part=toggle]"));
}

/** Ждёт настоящих scrypt и ответа подставной панели. */
export async function until(check: () => void) {
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    check();
  }, { timeout: 12_000, interval: 5 });
}

/** Ждёт диалога фразы, вводит её и подтверждает. */
export async function typePhrase(phrase: string) {
  await until(() => expect(testid("owner-phrase")).not.toBeNull());
  const form = testid("owner-phrase")!;
  form.querySelector("input")!.value = phrase;
  await click(form.querySelector<HTMLButtonElement>('button[type="submit"]'));
}
