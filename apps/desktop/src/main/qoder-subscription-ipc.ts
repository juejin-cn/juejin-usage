import { ipcMain, net } from 'electron';
import { createQoderSubscriptionReader, loadQoderAccount } from './qoder-subscription';

export const QODER_SUBSCRIPTION_GET_CHANNEL = 'qoder-subscription:get';

export function registerQoderSubscriptionIpc(): () => void {
  // Core decrypts `auth.v1.dat` with Qoder's own Chromium key; our safeStorage key never fits it.
  const readQoderSubscription = createQoderSubscriptionReader(
    (options) => loadQoderAccount(options),
    (url, init) => net.fetch(url instanceof URL ? url.href : url, init),
  );
  ipcMain.removeHandler(QODER_SUBSCRIPTION_GET_CHANNEL);
  ipcMain.handle(QODER_SUBSCRIPTION_GET_CHANNEL, (_event, options?: { forceRefresh?: boolean }) => readQoderSubscription({ forceRefresh: options?.forceRefresh === true }));
  return () => ipcMain.removeHandler(QODER_SUBSCRIPTION_GET_CHANNEL);
}
