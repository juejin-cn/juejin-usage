/**
 * Runtime transport. Electron injects `net.fetch` (Chromium proxy/PAC);
 * CLI and Tauri inject `system-proxy.ts` (env / macOS system proxy).
 * Without an injection this is Node's plain fetch.
 */
let subscriptionFetch: typeof fetch = (...args) => globalThis.fetch(...args);
export function setSubscriptionFetch(fetcher: typeof fetch): void {
  subscriptionFetch = fetcher;
}
export const fetchSubscription: typeof fetch = (...args) => subscriptionFetch(...args);
