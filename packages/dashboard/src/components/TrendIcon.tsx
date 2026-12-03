export function TrendIcon({
  direction,
  className = 'size-3.5 shrink-0',
}: {
  direction: 'up' | 'down';
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
    >
      {direction === 'up' ? (
        <>
          <path d="M18 5l3 3l-3 3" />
          <path d="M3 18h2.397a5 5 0 0 0 4.096 -2.133l4.014 -5.734a5 5 0 0 1 4.096 -2.133h3.397" />
        </>
      ) : (
        <>
          <path d="M3 6h2.397a5 5 0 0 1 4.096 2.133l4.014 5.734a5 5 0 0 0 4.096 2.133h3.397" />
          <path d="M18 19l3 -3l-3 -3" />
        </>
      )}
    </svg>
  );
}
