import { Button, Card } from '@heroui/react';
import { RefreshCw, TriangleAlert } from 'lucide-react';

interface DashboardLoadErrorProps {
  message: string;
  onRetry: () => void;
}

/**
 * Explicit first-screen failure state: replaces the infinite skeleton with the
 * concrete error, a retry action and the local log location.
 */
export function DashboardLoadError({
  message,
  onRetry,
}: DashboardLoadErrorProps) {
  return (
    <Card className="w-full rounded-2xl" role="alert">
      <Card.Content className="flex flex-col items-start gap-3 p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <TriangleAlert aria-hidden="true" className="size-5 text-danger" />
          <h2 className="text-base font-semibold text-foreground">
            用量数据加载失败
          </h2>
        </div>
        <p className="text-sm break-words text-foreground/75">{message}</p>
        <p className="text-xs leading-relaxed text-muted">
          可以点击重试重新读取本地数据；如果持续失败，请查看日志目录{' '}
          <code className="rounded bg-surface-secondary px-1 py-0.5 font-mono text-[11px] text-foreground/80">
            ~/.ai-usage/logs/
          </code>{' '}
          中的 daemon.log / sync.log。
        </p>
        <Button size="sm" variant="secondary" onPress={onRetry}>
          <RefreshCw aria-hidden="true" className="size-3.5" />
          重试
        </Button>
      </Card.Content>
    </Card>
  );
}
