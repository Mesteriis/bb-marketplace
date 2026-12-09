// The stands' network, closed for the process: imported by the common base of tests and by every stand that starts the
// plugin itself (the browser stands, the payroll build check).
/**
 * Stands never reach the network (review of K3d-1/K3d-R, 5): the plugin's adapters take the global `fetch` (ЦБ РФ, ЕЦБ,
 * ZenMoney, Jira), so every address but the loopback is refused here, once for the process. A test that needs an answer
 * substitutes `fetch` itself (`t.mock.method(globalThis, "fetch", …)`); its mock replaces this one and is undone after it.
 */
const loopback = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/u;
const openFetch = globalThis.fetch;
if (!(openFetch as { closedNetwork?: boolean }).closedNetwork) {
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!loopback.test(url.hostname)) throw new TypeError(`Сеть на стенде закрыта: ${url.hostname}`);
    return openFetch(input, init);
  }, { closedNetwork: true }) as typeof fetch;
}
