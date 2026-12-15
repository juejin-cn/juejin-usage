import { Button, Description, Input, Label, Modal, Tabs, TextField } from '@heroui/react';
import { Check, Copy, Eye, EyeOff, LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Protocol, RouterProvider } from '@juejin-opensource/jusage-core/agent-router';
import {
  customCredentialChanged,
  draftCustomGatewayProvider,
  type CustomGatewayProviderInput,
} from '@/lib/gateway-onboarding';
import { routerErrorMessage, routerRequest } from '@/lib/agent-router';
import { GatewayModelRow } from './GatewayModelRow';
import { GatewayModelExpand, GatewayModelSearch, useGatewayModelBrowser } from './GatewayModelBrowser';

const PROTOCOL_TABS: readonly { id: Protocol; label: string; placeholder: string }[] = [
  { id: 'chat', label: 'OpenAI Chat', placeholder: 'https://api.openai.com/v1' },
  { id: 'responses', label: 'Responses', placeholder: 'https://api.openai.com/v1' },
  { id: 'messages', label: 'Anthropic', placeholder: 'https://api.anthropic.com' },
  { id: 'gemini', label: 'Gemini', placeholder: 'https://generativelanguage.googleapis.com' },
];

function parseModels(value: string): string[] {
  return value.split(/[,，\n]+/).map(item => item.trim()).filter(Boolean);
}

export function GatewayCustomProviderModal({
  provider,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  provider?: RouterProvider;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: CustomGatewayProviderInput) => Promise<void>;
}) {
  const editing = Boolean(provider);
  const [name, setName] = useState(provider?.name ?? '');
  const [protocol, setProtocol] = useState<Protocol>(provider?.protocol ?? 'chat');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState(editing);
  const [showKey, setShowKey] = useState(false);
  const [copied, setCopied] = useState(false);
  const [models, setModels] = useState<string[]>(provider?.models ?? []);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set(provider?.excludedModels ?? []));
  const [modelInput, setModelInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const saving = busy || fetching || loadingKey;
  const browser = useGatewayModelBrowser(models);
  const bindingChanged = !provider || customCredentialChanged(provider, { protocol, baseUrl });
  const canFetch = Boolean(baseUrl.trim()) && (Boolean(apiKey.trim()) || !bindingChanged);
  const activeProtocolTab = PROTOCOL_TABS.find(item => item.id === protocol) ?? PROTOCOL_TABS[0]!;

  useEffect(() => {
    if (!provider) return;
    let cancelled = false;
    routerRequest<{ key: string | null }>('/credentials/reveal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: provider.id }),
    }).then(result => {
      if (cancelled || !result.key) return;
      setSavedKey(result.key);
      setApiKey(result.key);
    }).catch(error => {
      if (!cancelled) setLocalError(routerErrorMessage(error instanceof Error ? error.message : String(error)));
    }).finally(() => { if (!cancelled) setLoadingKey(false); });
    return () => { cancelled = true; };
  }, [provider]);

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(apiKey.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setLocalError('复制失败，请手动选择密钥。');
    }
  }

  function addModels() {
    const added = parseModels(modelInput);
    if (!added.length) return;
    setModels(previous => [...new Set([...previous, ...added])]);
    setExcluded(previous => { const next = new Set(previous); added.forEach(model => next.delete(model)); return next; });
    setModelInput('');
  }

  function setSelected(list: string[], selected: boolean) {
    setExcluded(previous => {
      const next = new Set(previous);
      list.forEach(model => { if (selected) next.delete(model); else next.add(model); });
      return next;
    });
  }

  async function fetchModels() {
    setLocalError(null);
    setFetching(true);
    try {
      const draft = draftCustomGatewayProvider({ name, protocol, baseUrl, apiKey, models: [] }, provider);
      const catalog = await routerRequest<{ models: string[] }>('/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: draft, key: apiKey.trim() }),
      });
      if (!catalog.models.length) throw new Error('当前地址未返回可用模型，请手动填写模型 ID。');
      setModels(catalog.models.slice(0, 128));
      setExcluded(new Set());
    } catch (error) {
      setLocalError(routerErrorMessage(error instanceof Error ? error.message : String(error)));
    } finally {
      setFetching(false);
    }
  }

  async function submit() {
    setLocalError(null);
    const pending = parseModels(modelInput);
    const all = [...new Set([...models, ...pending])];
    const unchangedKey = !bindingChanged && savedKey !== null && apiKey.trim() === savedKey;
    try {
      await onSubmit({
        name,
        protocol,
        baseUrl,
        apiKey: unchangedKey ? '' : apiKey,
        models: all,
        excludedModels: all.filter(model => excluded.has(model) && !pending.includes(model)),
      });
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    }
  }

  const heading = editing ? '编辑供应商' : '自定义供应商';

  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={open => { if (!open && !saving) onClose(); }}
      variant="opaque"
      isDismissable={!saving}
      isKeyboardDismissDisabled={saving}
    >
      <Modal.Container size="lg" scroll="inside" className="p-4 sm:p-6">
        <Modal.Dialog
          aria-label={heading}
          className="flex w-full max-w-[38rem] flex-col overflow-hidden p-0!"
        >
          <Modal.CloseTrigger aria-label={`关闭${heading}`} isDisabled={saving} className="end-4 top-4" />

          <Modal.Header className="shrink-0 border-b border-border/60 px-4 py-4 pe-12 sm:ps-6">
            <Modal.Heading className="text-base font-semibold text-foreground">{heading}</Modal.Heading>
          </Modal.Header>

          <Modal.Body className="m-0! flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
            {localError || error ? (
              <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-soft-foreground">
                {localError || error}
              </p>
            ) : null}

            <div className="grid min-w-0 shrink-0 gap-4">
              <TextField className="grid gap-1.5" value={name} isDisabled={saving} isRequired onChange={setName}>
                <Label className="text-sm font-medium text-foreground">供应商名称</Label>
                <Input placeholder="例如 My Relay" autoComplete="off" />
              </TextField>

              <div className="grid gap-1.5">
                <span className="text-sm font-medium text-foreground">接入协议</span>
                <Tabs
                  className="w-full min-w-0"
                  isDisabled={saving}
                  selectedKey={protocol}
                  onSelectionChange={key => setProtocol(key as Protocol)}
                >
                  <Tabs.ListContainer className="panel-tabs-fixed">
                    <Tabs.List
                      aria-label="接入协议"
                      className="grid w-full grid-cols-2 *:h-8 *:justify-center *:px-2 *:text-xs *:font-medium *:data-[selected=true]:text-accent-foreground min-[440px]:grid-cols-4"
                    >
                      {PROTOCOL_TABS.map(item => (
                        <Tabs.Tab key={item.id} id={item.id}>
                          <span>{item.label}</span>
                          <Tabs.Indicator className="bg-accent" />
                        </Tabs.Tab>
                      ))}
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
              </div>

              <TextField className="grid gap-1.5" value={baseUrl} isDisabled={saving} isRequired onChange={setBaseUrl}>
                <Label className="text-sm font-medium text-foreground">Base URL</Label>
                <Input
                  className="font-mono text-[13px]"
                  placeholder={activeProtocolTab.placeholder}
                  autoComplete="off"
                />
              </TextField>

              <TextField className="grid gap-1.5" value={apiKey} isDisabled={saving} isRequired={bindingChanged} onChange={setApiKey}>
                <Label className="text-sm font-medium text-foreground">API 密钥</Label>
                <div className="relative">
                  <Input
                    className="w-full pr-16 font-mono text-[13px]"
                    type={showKey ? 'text' : 'password'}
                    placeholder={loadingKey ? '正在读取…' : '粘贴 API 密钥'}
                    autoComplete="off"
                  />
                  <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      className="size-7 min-h-7 min-w-7 text-muted hover:text-foreground"
                      aria-label={showKey ? '隐藏 API 密钥' : '显示 API 密钥'}
                      isDisabled={!apiKey}
                      onPress={() => setShowKey(value => !value)}
                    >
                      {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </Button>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      className="size-7 min-h-7 min-w-7 text-muted hover:text-foreground"
                      aria-label="复制 API 密钥"
                      isDisabled={!apiKey.trim()}
                      onPress={() => void copyKey()}
                    >
                      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                    </Button>
                  </div>
                </div>
                <Description className="text-xs text-muted">密钥加密保存在本机。</Description>
              </TextField>
            </div>

            <section aria-label="模型配置" className="grid min-w-0 shrink-0 gap-3 border-t border-border/60 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-foreground">模型</h3>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                  {models.length ? (
                    <>
                      <span className="mr-1 text-xs tabular-nums text-muted">
                        {models.filter(model => !excluded.has(model)).length} / {models.length}
                      </span>
                      <Button size="sm" variant="ghost" className="transform-none! h-6 px-2 text-xs text-muted hover:text-foreground" isDisabled={saving || !browser.filtered.length} onPress={() => setSelected(browser.filtered, true)}>全选</Button>
                      <Button size="sm" variant="ghost" className="transform-none! h-6 px-2 text-xs text-muted hover:text-foreground" isDisabled={saving || !browser.filtered.length} onPress={() => setSelected(browser.filtered, false)}>全不选</Button>
                    </>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    className="transform-none! h-7 gap-1 rounded-full px-2.5 text-xs"
                    isDisabled={saving || !canFetch}
                    aria-busy={fetching}
                    onPress={() => void fetchModels()}
                  >
                    {fetching ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : <RefreshCw className="size-3" />}
                    获取模型
                  </Button>
                </div>
              </div>

              <GatewayModelSearch browser={browser} isDisabled={saving} />

              {browser.shown.length ? (
                <div
                  role="group"
                  aria-label="模型"
                  className="flex max-h-40 min-w-0 flex-wrap gap-1.5 overflow-y-auto overscroll-contain rounded-xl border border-border/60 bg-surface-secondary/40 p-2.5 [scrollbar-gutter:stable]"
                >
                  {browser.shown.map(model => (
                    <GatewayModelRow
                      key={model}
                      id={model}
                      name={model}
                      now={0}
                      selected={!excluded.has(model)}
                      disabled={saving}
                      onChange={value => setSelected([model], value)}
                    />
                  ))}
                </div>
              ) : models.length ? (
                <p className="text-xs text-muted">无匹配模型</p>
              ) : null}

              <GatewayModelExpand browser={browser} />

              <div className="flex items-center gap-2">
                <TextField className="min-w-0 flex-1" value={modelInput} isDisabled={saving} onChange={setModelInput}>
                  <Label className="sr-only">添加模型</Label>
                  <Input
                    className="font-mono text-[13px]"
                    placeholder="模型 ID，多个用逗号分隔"
                    autoComplete="off"
                    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addModels(); } }}
                  />
                </TextField>
                <Button
                  size="sm"
                  variant="secondary"
                  className="transform-none! h-9 shrink-0 gap-1 px-3 text-xs"
                  isDisabled={saving || !modelInput.trim()}
                  onPress={addModels}
                >
                  <Plus className="size-3.5" />
                  添加
                </Button>
              </div>
              {!models.length ? <p className="text-xs leading-relaxed text-muted">不填则保存后自动获取。</p> : null}
            </section>
          </Modal.Body>

          <Modal.Footer className="mt-0! shrink-0 flex-row items-center justify-end gap-2 border-t border-border/60 px-4 py-3 sm:px-6">
            <Button size="sm" variant="ghost" isDisabled={saving} onPress={onClose}>取消</Button>
            <Button size="sm" variant="primary" className="min-w-18 rounded-full px-4" isDisabled={saving} aria-busy={busy} onPress={() => void submit()}>
              {busy ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
              {editing ? '保存' : '添加'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
