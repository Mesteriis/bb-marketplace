import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Language } from "../../core/i18n/language.ts";
import { repositoryKey } from "../../core/project-workspace.ts";
import type { Account } from "../../core/providers.ts";
import { accountHosts, COPY_TIMEOUT_MS, forgeHosts, serverCheckMinutes, serverCheckSettings } from "../../core/server-check.ts";
import { failureFor, type Copy } from "../../core/workspace.ts";
import { hostContract } from "./host-contract.ts";
import { createServerCheck, type Looked, type WatchCopy } from "./server-check-service.ts";
import type { SettingsRegistry } from "./settings-rpc.ts";

type Caller = {experimental_caller: {kind: string}};
type Deps = {
  /** The attached copies, as the Projects page lists them. */
  copies(): Promise<Copy[]>;
  accounts(): Promise<Account[]>;
  /** The projects folder setting. */
  rules(): Promise<{root: string}>;
  language(): Promise<Language>;
};
const pushSent = z.object({ok: z.literal(true), channels: z.array(z.string())});

/**
 * The background server check of the attached copies: the two settings (off by default; the owner's settings section writes
 * them through the registry, an agent has no way to), the `server-check-watch` service and the status for the settings page.
 */
export function serverCheckHandlers(bb: BbPluginApi, deps: Deps, registry?: SettingsRegistry) {
  const settings = bb.settings.define({
    serverCheckEnabled: {type: "boolean", label: "Check the servers of attached projects in the background", default: false,
      description: "Only asks each server where its branches are (git ls-remote, outside any repository) and writes nothing to your copies."},
    serverCheckMinutes: {type: "number", label: "Server check every (minutes)", experimental_schema: serverCheckMinutes, default: 15},
  });
  registry?.add("servercheck", ["serverCheckEnabled", "serverCheckMinutes"], values => settings.experimental_set(values as never));
  const host = bb.hosts.experimental_client({contract: hostContract});
  const byId = new Map<string, Copy>();
  const watch = createServerCheck({
    async settings() {
      const current = await settings.get();
      return serverCheckSettings.parse({enabled: current.serverCheckEnabled === true, minutes: current.serverCheckMinutes});
    },
    async copies(): Promise<WatchCopy[]> {
      const copies = await deps.copies();
      byId.clear();
      for (const copy of copies) byId.set(copy.id, copy);
      return copies.map(copy => ({id: copy.id, repository: repositoryKey(copy), name: copy.repositoryName || copy.root.split(/[\\/]/).pop() || copy.root}));
    },
    async read(watched, network, signal): Promise<Looked> {
      const copy = byId.get(watched.id);
      if (!copy) throw new Error("NOT_FOUND");
      const accounts = await deps.accounts();
      const {root} = await deps.rules();
      // The host reads the copy's address itself, checks it against these hosts and asks that address outside any repository.
      const answer = await host.call("serverCheck", {projectsRoot: root, root: copy.root, hosts: forgeHosts(accounts), https: accountHosts(accounts), network},
        {hostId: copy.hostId, signal, timeoutMs: COPY_TIMEOUT_MS + 30_000});
      if (!answer.ok) throw new Error(answer.code === "GIT_RESULT_UNKNOWN" ? "CHECK_FAILED" : answer.code);
      return {branch: answer.branch, localSha: answer.localSha, heads: answer.heads};
    },
    kv: bb.storage.kv,
    async notify(text) {
      try {
        await bb.sdk.plugins.callRpc({pluginId: "push-notifications", method: "notifications.send", input: text, outputSchema: pushSent, signal: AbortSignal.timeout(15_000)});
      } catch (error) {
        // A missing or disabled Push notifications must not stop the checking.
        bb.log.warn("Server check notice not pushed: " + (error instanceof Error ? error.message : String(error)));
      }
    },
    language: deps.language,
    now: Date.now,
    wait: (ms, signal) => new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, {once: true});
    }),
    log: message => bb.log.warn(message),
  });
  bb.background.service("server-check-watch", {start: signal => watch.service.start(signal)});
  return {
    serverCheckStatus: async (_input: object, context: Caller) => {
      if (context.experimental_caller.kind !== "client") return failureFor(undefined, "ACCESS_DENIED");
      const {summary, skipped} = await watch.status();
      return {ok: true as const, lastAt: summary?.lastAt ?? null, errors: summary?.errors ?? 0, checked: summary?.checked ?? 0, skipped};
    },
  };
}
