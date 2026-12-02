import { AsyncLocalStorage } from "node:async_hooks";

/** Raised instead of a Jira or Credential Vault call while a screen is loading. */
export class OfflineRefusal extends Error {
  constructor() {
    super("Запрос к Jira или хранилищу ключей не выполняется при загрузке экрана.");
    this.name = "OfflineRefusal";
  }
}

const offline = new AsyncLocalStorage<true>();

/** Run a screen load: nothing inside it reaches Jira or Credential Vault. */
export function withoutNetwork<T>(work: () => Promise<T>): Promise<T> {
  return offline.run(true, work);
}

export function isOffline() {
  return offline.getStore() === true;
}

/**
 * The only way out of the process to Jira (`jiraTransport`) and to Credential Vault (`vaultJiraKeys`).
 * Inside `withoutNetwork` it refuses without calling `run`.
 */
export function outbound<T>(run: () => Promise<T>): Promise<T> {
  return isOffline() ? Promise.reject(new OfflineRefusal()) : run();
}
