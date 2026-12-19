const BOOT_SPLASH_ID = 'boot-splash';

/**
 * Remove the static startup shell from `index.html`.
 *
 * Called once after the React tree has committed (or immediately for the tiny
 * tray / notch views, which should not flash a full-window splash).
 */
export function dismissBootSplash(doc: Document = document): void {
  const splash = doc.getElementById(BOOT_SPLASH_ID);
  if (!splash) return;
  splash.remove();
}
