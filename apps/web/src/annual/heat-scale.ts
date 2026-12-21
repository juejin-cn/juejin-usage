// Anchor the curve at a typical active day so one outlier cannot flatten the year.
export function createHeatScale(daily?: Record<string, number>) {
  const values = Object.values(daily ?? {}).filter(v => v > 0).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median = values.length ? (values[middle] + values[(values.length - 1) - middle]) / 2 : 1;
  const max = values.at(-1);

  return (tokens: number) => {
    if (!tokens) return { height: 3.5, level: 0 as const };
    const ratio = tokens / (tokens + median);
    const level = ratio < 1 / 3 ? 1 : ratio < 2 / 3 ? 2 : 3;
    return { height: tokens === max ? 82 : 8 + 64 * ratio, level } as const;
  };
}
