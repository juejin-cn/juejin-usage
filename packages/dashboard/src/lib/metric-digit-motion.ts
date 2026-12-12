/**
 * Whether a numeric metric may roll its digits (@number-flow/react) on this host.
 *
 * Windows WebView2 keeps the previous glyph layer when NumberFlow animates a
 * value: the dashboard DIN stack (`DIN Alternate` → `Arial Narrow` → `Arial`)
 * resolves to a font whose glyph box does not fit the 1em digit stack, so the
 * outgoing and incoming digits overlap and stay overlapped until the next
 * re-render. macOS is unaffected. Reported in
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
