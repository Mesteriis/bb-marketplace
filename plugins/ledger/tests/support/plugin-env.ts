// The environment the plugin itself reads (server.ts and its adapters). A test stand must not inherit the live plugin's
// settings from the shell — LEDGER_TRUST_LOCAL_BB turns the key off (unlock → 403), LEDGER_GITHUB_BACKUP with
// LEDGER_BACKUP_GH would reach the real GitHub CLI. Each stand clears all of them, sets its own, and restores the shell's after.
import { fileURLToPath } from "node:url";

export const pluginEnvNames = [
  "LEDGER_AUTONAME_CONFIG", "LEDGER_BACKUP_GH", "LEDGER_BACKUP_GIT_DIR", "LEDGER_BACKUP_KEY", "LEDGER_BACKUP_PRIVATE_GIT_DIR",
  "LEDGER_GITHUB_BACKUP", "LEDGER_OWNER_VERIFIER_SHA256", "LEDGER_PDF_TEXT_CHILD", "LEDGER_RESTORE_PROFILE", "LEDGER_TRUST_LOCAL_BB",
] as const;
export type PluginEnvName = typeof pluginEnvNames[number];

/** A GitHub CLI that does not exist: a stand that turns the GitHub copy on can never reach the real `gh`. */
export const noGithubCli = fileURLToPath(new URL("./no-gh-in-tests", import.meta.url));

let shell: Map<PluginEnvName, string | undefined> | null = null;
let open = 0;

/**
 * Clears every variable of `pluginEnvNames`, sets `values` and returns the function that ends this isolation. The shell's
 * values are saved by the first isolation and put back when the last one ends, whatever order they end in (two stands in
 * one test, `t.after` hooks run in the order they were added). `LEDGER_BACKUP_GH` is the missing CLI above unless the stand
 * names its own.
 */
export function isolatePluginEnv(values: Partial<Record<PluginEnvName, string>> = {}): () => void {
  shell ??= new Map(pluginEnvNames.map(name => [name, process.env[name]] as const));
  open++;
  for (const name of pluginEnvNames) delete process.env[name];
  for (const [name, value] of Object.entries({ LEDGER_BACKUP_GH: noGithubCli, ...values })) if (value !== undefined) process.env[name] = value;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (--open > 0 || !shell) return;
    for (const [name, value] of shell) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    shell = null;
  };
}

/** The same for one test: restored when it ends. */
export function pluginEnvFor(t: { after(fn: () => void): void }, values: Partial<Record<PluginEnvName, string>> = {}) {
  t.after(isolatePluginEnv(values));
}
