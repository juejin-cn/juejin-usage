/**
 * Tally local-only fork switch.
 *
 * Keeps upstream Juejin upload / OAuth code dormant without deleting large
 * blocks of upstream files, minimizing merge conflicts when pulling updates.
 * Set `TALLY_ALLOW_JUEJIN=1` to re-enable upstream Juejin behavior (e.g. tests).
 */
export function isTallyLocalOnly(): boolean {
  return process.env.TALLY_ALLOW_JUEJIN !== '1';
}
