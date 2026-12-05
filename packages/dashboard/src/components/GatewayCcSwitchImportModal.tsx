import { Button, Checkbox, Modal, Skeleton } from '@heroui/react';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CcSwitchImportCandidate } from '@juejin-opensource/jusage-core/agent-router';
import { routerErrorMessage, routerRequest } from '@/lib/agent-router';

const IMPORT_PATH = '/import/cc-switch';
const MAX_IMPORT_SELECTION = 64;
const APP_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  claude_code: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
};

interface ImportList {
  found: boolean;
  providers: (Pick<CcSwitchImportCandidate, 'id' | 'name' | 'appType' | 'baseUrl'> & { imported: boolean })[];
}

interface ImportResult {
  imported: string[];
  failed: { id: string; error: string }[];
  startError: string | null;
}

export function GatewayCcSwitchImportModal({ onClose, onImported }: {
  onClose: () => void;
  onImported: () => void;
}) {
  const [list, setList] = useState<ImportList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [hasImported, setHasImported] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    routerRequest<ImportList>(IMPORT_PATH, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setList(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(String(reason instanceof Error ? reason.message : reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  function reload() {
    setError(null);
    setLoading(true);
    setList(null);
    setSelected(new Set());
    setResult(null);
    setRevision(previous => previous + 1);
  }

  async function importSelected() {
    setError(null);
    setResult(null);
    setImporting(true);
    try {
      const next = await routerRequest<ImportResult>(IMPORT_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: [...selected] }),
      });
      setResult(next);
      if (next.imported.length) {
        const imported = new Set(next.imported);
        setList(previous => previous && { ...previous, providers: previous.providers.map(provider => imported.has(provider.id) ? { ...provider, imported: true } : provider) });
        setSelected(new Set(next.failed.map(item => item.id)));
        setHasImported(true);
        onImported();
      }
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason));
    } finally {
      setImporting(false);
    }
  }

  function setChecked(id: string, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const rowErrors = new Map(result?.failed.map(item => [item.id, item.error]));
  const importableIds = list?.providers.filter(provider => !provider.imported).map(provider => provider.id) ?? [];
  const selectionLimit = Math.min(importableIds.length, MAX_IMPORT_SELECTION);
  const allSelected = selectionLimit > 0 && selected.size === selectionLimit;

  return (
    <Modal.Backdrop isOpen onOpenChange={open => { if (!open && !importing) onClose(); }} variant="opaque" isDismissable={!importing} isKeyboardDismissDisabled={importing}>
      <Modal.Container size="sm" scroll="inside">
        <Modal.Dialog aria-label="从 CC Switch 导入" className="w-full max-w-[33.6rem] p-4 sm:p-5">
          <Modal.CloseTrigger aria-label="关闭 CC Switch 导入" isDisabled={importing} />
          <Modal.Header><Modal.Heading>从 CC Switch 导入</Modal.Heading></Modal.Header>
          <Modal.Body className="grid content-start gap-2" aria-busy={loading}>
            {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground">{error}</p> : null}
            {result?.imported.length ? <p role="status" className="text-sm text-success">已导入 {result.imported.length} 个供应商</p> : null}
            {result?.startError ? <p role="alert" className="text-sm text-warning">{routerErrorMessage(result.startError)}</p> : null}
            {loading ? (
              <>
                <span role="status" className="sr-only">正在读取本机配置</span>
                <ul aria-hidden="true" className="grid gap-1">
                  {Array.from({ length: 4 }, (_, index) => (
                    <li key={index} className="flex min-h-14 items-center gap-3 px-3 py-2">
                      <Skeleton className="size-4 shrink-0 rounded" />
                      <div className="grid flex-1 gap-2">
                        <Skeleton className="h-3 w-28 max-w-full rounded" />
                        <Skeleton className="h-2.5 w-48 max-w-full rounded" />
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : list && !list.providers.length ? (
              <p role="status" className="py-4 text-sm text-muted">
                {list.found ? '未找到可导入的 API 密钥供应商。' : '未找到本机 CC Switch 配置。'}
              </p>
            ) : list ? (
              <>
                {selectionLimit > 0 ? (
                  <Checkbox
                    isSelected={allSelected}
                    isIndeterminate={selected.size > 0 && !allSelected}
                    isDisabled={importing}
                    onChange={checked => {
                      const remaining = importableIds.filter(id => !selected.has(id));
                      setSelected(checked ? new Set([...selected, ...remaining.slice(0, selectionLimit - selected.size)]) : new Set());
                    }}
                  >
                    <Checkbox.Content className="flex min-h-9 items-center gap-3 rounded-lg px-3 text-sm hover:bg-default">
                      <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                      {importableIds.length > MAX_IMPORT_SELECTION ? `全选（最多 ${MAX_IMPORT_SELECTION} 项）` : '全选'}
                    </Checkbox.Content>
                  </Checkbox>
                ) : null}
                <ul className="grid gap-1" aria-label="CC Switch 供应商">
                  {list.providers.map(provider => (
                    <li key={provider.id} className="min-w-0">
                      <Checkbox className="w-full" isSelected={provider.imported || selected.has(provider.id)} isDisabled={importing || provider.imported || (allSelected && !selected.has(provider.id))} onChange={checked => setChecked(provider.id, checked)}>
                        <Checkbox.Content className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 hover:bg-default">
                          <Checkbox.Control className="shrink-0"><Checkbox.Indicator /></Checkbox.Control>
                          <span className="grid min-w-0 flex-1 gap-0.5">
                            <span className="truncate text-sm font-medium">{provider.name}</span>
                            <span className="truncate text-xs text-muted">{APP_LABELS[provider.appType] ?? provider.appType} · {provider.baseUrl}</span>
                            {rowErrors.has(provider.id) ? <span role="alert" className="text-xs text-danger">{routerErrorMessage(rowErrors.get(provider.id)!)}</span> : null}
                          </span>
                          {provider.imported ? <span className="shrink-0 text-xs text-muted">已导入</span> : null}
                        </Checkbox.Content>
                      </Checkbox>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </Modal.Body>
          <Modal.Footer>
            <Button size="sm" variant="ghost" isDisabled={importing} onPress={onClose}>{hasImported ? '完成' : '关闭'}</Button>
            <Button size="sm" variant="outline" isDisabled={loading || importing} onPress={reload}>刷新列表</Button>
            <Button size="sm" variant="primary" isDisabled={loading || importing || !selected.size} aria-busy={importing} onPress={() => void importSelected()}>
              {importing ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : null}
              {importing ? `正在导入 (${selected.size})…` : `导入 (${selected.size})`}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
