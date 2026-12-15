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
      <Modal.Container size="sm" className="p-4 sm:p-5">
        <Modal.Dialog
          aria-label="CC Switch 导入"
          className="flex max-h-[min(82vh,36rem)] w-full max-w-[33.6rem] flex-col overflow-hidden p-0!"
        >
          <Modal.CloseTrigger aria-label="关闭 CC Switch 导入" isDisabled={importing} className="end-4 top-4" />
          <Modal.Header className="shrink-0 border-b border-border/60 px-4 py-4 pe-12 sm:px-5">
            <Modal.Heading>CC Switch 导入</Modal.Heading>
          </Modal.Header>
          <Modal.Body
            className="m-0! grid min-h-0 flex-1 content-start gap-2 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 [scrollbar-gutter:stable] [scrollbar-width:thin] [scrollbar-color:rgb(0_0_0/12%)_transparent] dark:[scrollbar-color:rgb(255_255_255/14%)_transparent] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-black/10 dark:[&::-webkit-scrollbar-thumb]:bg-white/15 [&::-webkit-scrollbar-track]:bg-transparent"
            aria-busy={loading}
          >
            {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground">{error}</p> : null}
            {result?.imported.length ? <p role="status" className="text-sm text-success">已导入 {result.imported.length} 个供应商</p> : null}
            {result?.startError ? <p role="alert" className="text-sm text-warning">{routerErrorMessage(result.startError)}</p> : null}
            {loading ? (
              <>
                <span role="status" className="sr-only">正在读取本机配置</span>
                <ul aria-hidden="true" className="grid gap-1">
                  {Array.from({ length: 4 }, (_, index) => (
                    <li key={index} className="flex min-h-14 min-w-0 items-center gap-3 py-2">
                      <Skeleton className="size-4 shrink-0 rounded" />
                      <div className="grid min-w-0 flex-1 gap-2">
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
              <ul className="grid min-w-0 gap-1" aria-label="CC Switch 供应商">
                {list.providers.map(provider => (
                  <li key={provider.id} className="min-w-0">
                    <Checkbox className="w-full min-w-0" isSelected={provider.imported || selected.has(provider.id)} isDisabled={importing || provider.imported || (allSelected && !selected.has(provider.id))} onChange={checked => setChecked(provider.id, checked)}>
                      <span className="block min-w-0 w-full rounded-lg transition-colors hover:bg-default has-[:focus-visible]:bg-default">
                        <Checkbox.Content className="flex min-h-14 w-full min-w-0 items-start gap-3 rounded-lg px-2 py-2 sm:px-3">
                          <Checkbox.Control className="mt-0.5 shrink-0"><Checkbox.Indicator /></Checkbox.Control>
                          <span className="grid min-w-0 flex-1 gap-0.5 overflow-hidden">
                            <span className="truncate text-sm font-medium">{provider.name}</span>
                            <span className="truncate text-xs text-muted">{APP_LABELS[provider.appType] ?? provider.appType} · {provider.baseUrl}</span>
                            {rowErrors.has(provider.id) ? <span role="alert" className="break-words text-xs text-danger">{routerErrorMessage(rowErrors.get(provider.id)!)}</span> : null}
                          </span>
                          {provider.imported ? <span className="shrink-0 self-center text-xs text-muted">已导入</span> : null}
                        </Checkbox.Content>
                      </span>
                    </Checkbox>
                  </li>
                ))}
              </ul>
            ) : null}
          </Modal.Body>
          <Modal.Footer className="shrink-0 flex-row flex-wrap items-center gap-2 border-t border-border/60 px-4 py-3 sm:px-5">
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
                <Checkbox.Content className="flex min-h-8 items-center gap-2 text-sm">
                  <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                  {importableIds.length > MAX_IMPORT_SELECTION ? `全选（最多 ${MAX_IMPORT_SELECTION} 项）` : '全选'}
                </Checkbox.Content>
              </Checkbox>
            ) : null}
            <div className="ms-auto flex items-center gap-2">
              <Button size="sm" variant="outline" isDisabled={loading || importing} onPress={reload}>刷新列表</Button>
              <Button size="sm" variant="primary" isDisabled={loading || importing || !selected.size} aria-busy={importing} onPress={() => void importSelected()}>
                {importing ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                {importing ? `正在导入 (${selected.size})…` : `导入 (${selected.size})`}
              </Button>
            </div>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
