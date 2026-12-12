/**
 * Whether a numeric metric may roll its digits (@number-flow/react) on this host.
 *
 * In Windows WebView2, outgoing digits were observed to overlap incoming
 * digits during NumberFlow animations and remain visible until the next
 * re-render. Reported in
 * https://github.com/juejin-cn/juejin-usage/issues/361
 *
 * Windows desktops therefore render the value as static text; the browser/CLI
 * panel and other desktop platforms keep the existing roll animation.
 */
export function shouldRollMetricDigits(
  platform: 'darwin' | 'win32' | 'linux' | null | undefined,
): boolean {
  return platform !== 'win32';
}
