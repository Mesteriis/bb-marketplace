import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { autoFetchMinutes, autoFetchSettings, COPY_TIMEOUT_MS, forgeHosts, httpsAccountFor } from "../../core/fetch-watch.ts";
import type { Language } from "../../core/i18n/language.ts";
import { repositoryKey } from "../../core/project-workspace.ts";
import type { Account } from "../../core/providers.ts";
import { failureFor, type Copy } from "../../core/workspace.ts";
import { createFetchWatch, type Seen, type WatchCopy } from "./fetch-watch-service.ts";
import { hostContract } from "./host-contract.ts";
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
 * Background fetch of the attached copies: the two settings (off by default; the owner's settings section writes them
 * through the registry, an agent has no way to), the `fetch-watch` service and the status line.
 */
export function fetchWatchHandlers(bb: BbPluginApi, deps: Deps, registry?: SettingsRegistry) {
  const settings = bb.settings.define({
    autoFetchEnabled: {type: "boolean", label: "Fetch attached projects in the background", default: false,
      description: "Only fetches the copies inside the projects folder, one at a time. The working tree and local branches are never changed."},
    autoFetchMinutes: {type: "number", label: "Background fetch every (minutes)", experimental_schema: autoFetchMinutes, default: 15},
  });
  registry?.add("fetch", ["autoFetchEnabled", "autoFetchMinutes"], values => settings.experimental_set(values as never));
  const host = bb.hosts.experimental_client({contract: hostContract});
  const kv = bb.storage.kv;
  const byId = new Map<string, Copy>();
  const watch = createFetchWatch({
    async settings() {
      const current = await settings.get();
      return autoFetchSettings.parse({enabled: current.autoFetchEnabled === true, minutes: current.autoFetchMinutes});
    },
    async copies(): Promise<WatchCopy[]> {
      const copies = await deps.copies();
      byId.clear();
      for (const copy of copies) byId.set(copy.id, copy);
      return copies.map(copy => ({id: copy.id, repository: repositoryKey(copy),
        name: copy.repositoryName || copy.root.split(/[\\/]/).pop() || copy.root}));
    },
    async read(watched, mode, signal): Promise<Seen> {
      const copy = byId.get(watched.id);
      if (!copy) throw new Error("NOT_FOUND");
      const target = {hostId: copy.hostId, signal, timeoutMs: COPY_TIMEOUT_MS + 30_000};
      const {root} = await deps.rules();
      let https: {username: string} | null = null;
      let hosts: string[] | undefined;
      if (mode === "fetch") {
        // The origin decides the account: an HTTPS origin uses the account of its server, an SSH one the user's own keys. The host
        // checks the address again itself and only fetches from a host one of these accounts is for.
        const accounts = await deps.accounts();
        const origin = await host.call("originUrl", {root: copy.root, identity: copy.identity}, target);
        if (!origin.ok) throw new Error(origin.code);
        const account = httpsAccountFor(origin.url, accounts);
        https = account ? {username: account.username} : null;
        hosts = forgeHosts(accounts);
      }
      const answer = await host.call("catalogGit", {projectsRoot: root, root: copy.root, action: mode === "fetch" ? "autoFetch" : "status", https, ...(hosts ? {hosts} : {})}, target);
      if (!answer.ok) throw new Error(answer.code === "GIT_RESULT_UNKNOWN" ? "FETCH_FAILED" : answer.code);
      const state = answer.value;
      return {branch: state.branch ?? null, upstream: state.upstream ?? null, behind: state.behind ?? 0};
    },
    kv,
    async notify(text) {
      try {
        await bb.sdk.plugins.callRpc({pluginId: "push-notifications", method: "notifications.send", input: text, outputSchema: pushSent, signal: AbortSignal.timeout(15_000)});
      } catch (error) {
        // A missing or disabled Push notifications must not stop the fetching.
        bb.log.warn("Fetch notice not pushed: " + (error instanceof Error ? error.message : String(error)));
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
  bb.background.service("fetch-watch", {start: signal => watch.service.start(signal)});
  const ownerOnly = (context: Caller) => context.experimental_caller.kind === "client";
  return {
    autoFetchStatus: async (_input: object, context: Caller) => {
      if (!ownerOnly(context)) return failureFor(undefined, "ACCESS_DENIED");
      const {summary, skipped} = await watch.status();
      return {ok: true as const, lastAt: summary?.lastAt ?? null, errors: summary?.errors ?? 0, fetched: summary?.fetched ?? 0, skipped};
    },
    autoFetchRelease: async ({copyId}: {copyId?: string | undefined}, context: Caller) => {
      if (!ownerOnly(context)) return failureFor(undefined, "ACCESS_DENIED");
      return {ok: true as const, released: await watch.release(copyId)};
    },
  };
}
