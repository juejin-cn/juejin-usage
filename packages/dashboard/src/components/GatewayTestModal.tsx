import { Button, Label, Modal, SearchField, Tabs, ToggleButton } from '@heroui/react';
import { Check, CircleAlert, CircleCheck, Copy, LoaderCircle, Play, Trash2, Zap } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ROUTER_PRESETS } from '@juejin-opensource/jusage-core/agent-router/presets';
import { isVisibleGatewayProvider } from '@/lib/gateway-channels';
import { gatewayToolName } from '@/lib/gateway-onboarding';
import { routerErrorMessage, routerRequest, type AgentRouterSnapshot } from '@/lib/agent-router';
import type { Protocol } from '@juejin-opensource/jusage-core/agent-router';

type TestResult = { ok: boolean; status: number; latencyMs: number; reply?: string; error?: string };
type Platform = 'windows' | 'unix';
type InspectorTab = 'results' | 'curl';

const CONCURRENCY = 4;
const PROTOCOLS: { id: Protocol; label: string; endpoint: string }[] = [
  { id: 'chat', label: 'OpenAI', endpoint: '/v1/chat/completions' },
  { id: 'responses', label: 'Responses', endpoint: '/v1/responses' },
  { id: 'messages', label: 'Anthropic', endpoint: '/v1/messages' },
  { id: 'gemini', label: 'Gemini', endpoint: '/v1beta/models/{model}:generateContent' },
];

function curlRequest(protocol: Protocol, model: string, token: string) {
  const m = JSON.stringify(model);
  switch (protocol) {
    case 'responses': return { path: '/v1/responses', headers: [`Authorization: Bearer ${token}`], body: `{"model": ${m}, "input": "hi"}` };
    case 'messages': return { path: '/v1/messages', headers: [`x-api-key: ${token}`, 'anthropic-version: 2023-06-01'], body: `{"model": ${m}, "max_tokens": 256, "messages": [{"role": "user", "content": "hi"}]}` };
    case 'gemini': return { path: `/v1beta/models/${model}:generateContent`, headers: [`x-goog-api-key: ${token}`], body: '{"contents": [{"parts": [{"text": "hi"}]}]}' };
    default: return { path: '/v1/chat/completions', headers: [`Authorization: Bearer ${token}`], body: `{"model": ${m}, "messages": [{"role": "user", "content": "hi"}]}` };
  }
}

function curlScript(platform: Platform, protocol: Protocol, base: string, token: string, model: string): string {
  const { path, headers, body } = curlRequest(protocol, model, token);
  const lines = [...headers, 'Content-Type: application/json'].map(header => `-H "${header}"`);
  if (platform === 'windows') {
    return [`@'`, body, `'@ | curl.exe ${base}${path} \``, ...lines.map(line => `  ${line} \``), `  --data-binary "@-"`].join('\n');
  }
  return [`curl ${base}${path} \\`, ...lines.map(line => `  ${line} \\`), `  -d '${body.replaceAll("'", `'\\''`)}'`].join('\n');
}

export function GatewayTestModal({ snapshot, onClose }: { snapshot: AgentRouterSnapshot; onClose: () => void }) {
  const ready = new Set(snapshot.providers.filter(item => item.ready).map(item => item.id));
  const providers = snapshot.config.providers.filter(p => p.enabled && ready.has(p.id) && isVisibleGatewayProvider(p));
  const [providerId, setProviderId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, TestResult | 'running'>>({});
  const [running, setRunning] = useState(false);
  const [token, setToken] = useState('');
  const [platform, setPlatform] = useState<Platform>(() => navigator.userAgent.includes('Windows') ? 'windows' : 'unix');
  const [base, setBase] = useState(`http://127.0.0.1:${snapshot.port}`);
  const [protocol, setProtocol] = useState<Protocol>('chat');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('results');
  const [copied, setCopied] = useState(false);

  const models = useMemo(
    () => providers
      .filter(p => !providerId || p.id === providerId)
      .flatMap(p => p.models.filter(model => !p.excludedModels?.includes(model)).map(model => `${p.alias ?? p.id}/${model}`)),
    [providers, providerId],
  );
  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? models.filter(id => id.toLowerCase().includes(needle)) : models;
  }, [models, query]);

  const bases = [`http://127.0.0.1:${snapshot.port}`, ...(snapshot.lanUrls ?? []).map(url => url.replace(/\/v1$/, ''))];
  const scriptModel = [...selected][0] ?? models[0] ?? 'provider/model';
  const activeProtocol = PROTOCOLS.find(item => item.id === protocol) ?? PROTOCOLS[0]!;

  useEffect(() => {
    routerRequest<{ token: string }>('/token').then(result => setToken(result.token)).catch(() => setToken(''));
  }, []);

  function toggle(list: string[], value: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      list.forEach(id => value ? next.add(id) : next.delete(id));
      return next;
    });
  }

  async function runTests() {
    const queue = [...selected];
    if (!queue.length || running) return;
    setInspectorTab('results');
    setRunning(true);
    setResults(previous => ({ ...previous, ...Object.fromEntries(queue.map(id => [id, 'running' as const])) }));
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const model = id;
        try {
          const result = await routerRequest<TestResult>('/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, protocol }) });
          setResults(previous => ({ ...previous, [model]: result }));
        } catch (error) {
          setResults(previous => ({ ...previous, [model]: { ok: false, status: 0, latencyMs: 0, error: error instanceof Error ? error.message : String(error) } }));
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    setRunning(false);
  }

  async function copyScript() {
    try {
      await navigator.clipboard.writeText(curlScript(platform, protocol, base, token || 'YOUR_API_KEY', scriptModel));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* Clipboard denied; the script stays selectable. */
    }
  }

  const masked = token ? `${token.slice(0, 3)}••••••••${token.slice(-4)}` : 'YOUR_API_KEY';
  const testedIds = Object.keys(results);
  const passCount = testedIds.filter(id => {
    const r = results[id];
    return r && r !== 'running' && r.ok;
  }).length;
  const failCount = testedIds.filter(id => {
    const r = results[id];
    return r && r !== 'running' && !r.ok;
  }).length;

  return <Modal.Backdrop isOpen onOpenChange={open => { if (!open && !running) onClose(); }} variant="opaque" isDismissable={!running}>
    <Modal.Container size="lg" scroll="inside" className="w-full p-4 sm:w-full sm:p-6">
      <Modal.Dialog
        aria-label="测试模型"
        className="flex h-[min(82vh,640px)] w-[min(94vw,54rem)] max-w-[54rem] flex-col overflow-hidden p-0!"
      >
        <Modal.CloseTrigger aria-label="关闭测试模型" isDisabled={running} className="end-3.5 top-3" />

        {/* Pinned workbench header: title + protocol switcher + live endpoint */}
        <Modal.Header className="shrink-0 flex-row flex-wrap items-center gap-3 border-b border-border/60 px-5 py-3.5 pr-12">
          <Modal.Heading className="shrink-0 text-[15px] font-medium text-foreground">测试模型</Modal.Heading>
          <Tabs
            className="w-fit shrink-0"
            selectedKey={protocol}
            onSelectionChange={key => { if (!running) { setProtocol(key as Protocol); setResults({}); } }}
          >
            <Tabs.ListContainer className="panel-tabs-fixed">
              <Tabs.List aria-label="协议" className="w-fit *:h-6 *:w-fit *:px-3 *:text-xs *:font-normal *:data-[selected=true]:text-accent-foreground">
                {PROTOCOLS.map(item => (
                  <Tabs.Tab key={item.id} id={item.id}>
                    <span>{item.label}</span>
                    <Tabs.Indicator className="bg-accent" />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          <div
            key={protocol}
            className="protocol-fade hidden min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface-secondary px-2.5 py-1 font-mono text-[11px] text-muted lg:inline-flex"
          >
            <span className="shrink-0 text-accent">POST</span>
            <span className="truncate">{activeProtocol.endpoint}</span>
          </div>
        </Modal.Header>

        {/* Fixed-height 2-column API/AI testing workbench */}
        <Modal.Body className="m-0! mt-0! flex min-h-0 flex-1 flex-col overflow-hidden! p-0!">
          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border/60 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:divide-x md:divide-y-0">
            {/* Left pane: provider filter + searchable model list */}
            <section className="flex min-h-0 flex-col bg-surface/40" aria-label="模型选择">
              <div className="grid shrink-0 gap-2.5 border-b border-border/50 px-4 py-3">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="供应商">
                  {[null, ...providers.map(p => p.id)].map(id => {
                    const provider = providers.find(p => p.id === id);
                    return (
                      <ToggleButton
                        key={id ?? 'all'}
                        size="sm"
                        className="transform-none! h-6 rounded-full px-2.5 text-xs transition-colors duration-150"
                        isSelected={providerId === id}
                        isDisabled={running}
                        onChange={() => { setProviderId(id); setSelected(new Set()); }}
                      >
                        {provider ? ROUTER_PRESETS.find(p => p.id === provider.preset)?.name ?? gatewayToolName(provider) : '全部'}
                      </ToggleButton>
                    );
                  })}
                </div>
                <SearchField value={query} onChange={setQuery} isDisabled={running || !models.length}>
                  <Label className="sr-only">搜索模型</Label>
                  <SearchField.Group className="h-8! min-h-8!">
                    <SearchField.SearchIcon />
                    <SearchField.Input className="text-xs!" placeholder="搜索模型…" />
                    <SearchField.ClearButton />
                  </SearchField.Group>
                </SearchField>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs tabular-nums text-muted">已选 {selected.size} / {models.length}</span>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="transform-none! h-6 px-2 text-xs text-muted hover:text-foreground" isDisabled={running || !filteredModels.length} onPress={() => toggle(filteredModels, true)}>全选</Button>
                    <Button size="sm" variant="ghost" className="transform-none! h-6 px-2 text-xs text-muted hover:text-foreground" isDisabled={running || !selected.size} onPress={() => toggle(filteredModels, false)}>全不选</Button>
                    <Button
                      size="sm"
                      variant="primary"
                      className="transform-none! ml-1 h-7 gap-1.5 rounded-full px-3 text-xs"
                      isDisabled={running || !selected.size}
                      aria-busy={running}
                      onPress={() => void runTests()}
                    >
                      {running ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : <Play className="size-3 fill-current" />}
                      {running ? '测试中…' : `测试${selected.size ? ` ${selected.size} 个` : ''}`}
                    </Button>
                  </div>
                </div>
              </div>

              <div
                role="group"
                aria-label="模型"
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [scrollbar-gutter:stable]"
              >
                {filteredModels.length ? (
                  <div className="grid gap-1">
                    {filteredModels.map(id => {
                      const isSelected = selected.has(id);
                      const result = results[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          role="checkbox"
                          aria-checked={isSelected}
                          disabled={running}
                          onClick={() => toggle([id], !isSelected)}
                          className={`flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 disabled:cursor-default disabled:opacity-60 ${
                            isSelected
                              ? 'bg-accent/10 text-accent'
                              : 'text-foreground hover:bg-surface-secondary/70'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`flex size-4 shrink-0 items-center justify-center rounded-md border transition-colors duration-150 ${
                              isSelected
                                ? 'border-accent bg-accent text-accent-foreground'
                                : 'border-border bg-surface'
                            }`}
                          >
                            {isSelected ? <Check className="size-3" /> : null}
                          </span>
                          <span title={id} className="min-w-0 flex-1 truncate font-mono text-xs">{id}</span>
                          {result === 'running' ? (
                            <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted motion-reduce:animate-none" />
                          ) : result ? (
                            <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${
                              result.ok
                                ? 'bg-success-soft text-success-soft-foreground'
                                : 'bg-danger-soft text-danger-soft-foreground'
                            }`}>
                              {result.ok ? `${(result.latencyMs / 1000).toFixed(1)}s` : (result.status ? `${result.status}` : '失败')}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted">
                    {models.length ? '无匹配模型' : '暂无可测试的模型，请先登录供应商'}
                  </div>
                )}
              </div>
            </section>

            {/* Right pane: Results / cURL inspector with edge-hugging scrollbar */}
            <section className="flex min-h-0 flex-col bg-background/40" aria-label="响应与请求预览">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5">
                <Tabs
                  className="w-fit shrink-0"
                  selectedKey={inspectorTab}
                  onSelectionChange={key => setInspectorTab(key as InspectorTab)}
                >
                  <Tabs.ListContainer className="panel-tabs-fixed">
                    <Tabs.List aria-label="视图切换" className="w-fit *:h-6 *:w-fit *:px-3 *:text-xs *:font-normal *:data-[selected=true]:text-accent-foreground">
                      <Tabs.Tab id="results">
                        <span>测试结果{testedIds.length ? ` (${testedIds.length})` : ''}</span>
                        <Tabs.Indicator className="bg-accent" />
                      </Tabs.Tab>
                      <Tabs.Tab id="curl">
                        <span>cURL</span>
                        <Tabs.Indicator className="bg-accent" />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>

                {inspectorTab === 'results' ? (
                  testedIds.length ? (
                    <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
                      {passCount > 0 ? <span className="text-success">通过 {passCount}</span> : null}
                      {failCount > 0 ? <span className="text-danger">失败 {failCount}</span> : null}
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label="清空测试结果"
                        className="size-6 min-h-6 min-w-6 text-muted hover:text-foreground"
                        isDisabled={running}
                        onPress={() => setResults({})}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ) : null
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="复制 curl 脚本"
                    className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
                    onPress={() => void copyScript()}
                  >
                    {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                    {copied ? '已复制' : '复制'}
                  </Button>
                )}
              </div>

              {inspectorTab === 'results' ? (
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 [scrollbar-gutter:stable]">
                  {testedIds.length ? (
                    <ul className="panel-fade-in grid min-w-0 gap-2.5" aria-label="测试结果">
                      {testedIds.map(id => {
                        const result = results[id];
                        return (
                          <li key={id} className="grid min-w-0 gap-2 rounded-xl border border-border/60 bg-surface p-3 text-xs">
                            <div className="flex min-w-0 items-center gap-2">
                              {result === 'running' ? (
                                <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted motion-reduce:animate-none" />
                              ) : result.ok ? (
                                <CircleCheck className="size-3.5 shrink-0 text-success" />
                              ) : (
                                <CircleAlert className="size-3.5 shrink-0 text-danger" />
                              )}
                              <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={id}>{id}</span>
                              {result === 'running' ? (
                                <span className="shrink-0 text-muted">请求中…</span>
                              ) : (
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <span className={`rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${
                                    result.ok
                                      ? 'bg-success-soft text-success-soft-foreground'
                                      : 'bg-danger-soft text-danger-soft-foreground'
                                  }`}>
                                    {result.ok ? (result.status || 200) : (result.status ? `HTTP ${result.status}` : '失败')}
                                  </span>
                                  <span className="tabular-nums text-muted">{(result.latencyMs / 1000).toFixed(1)}s</span>
                                </div>
                              )}
                            </div>
                            {result !== 'running' ? (
                              <p className={`break-words rounded-lg bg-surface-secondary/60 px-2.5 py-1.5 leading-relaxed ${result.ok ? 'text-foreground/80' : 'text-danger'}`}>
                                {result.ok ? result.reply || '(空回复)' : routerErrorMessage(result.error ?? 'GATEWAY_FAILED')}
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="panel-fade-in flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                      <span className="flex size-10 items-center justify-center rounded-2xl bg-surface-secondary text-muted">
                        <Zap className="size-4" aria-hidden="true" />
                      </span>
                      <p className="text-sm text-foreground">选择模型开始连通性测试</p>
                      <p className="text-xs text-muted">在左侧勾选一个或多个模型，点击「测试」查看响应与耗时</p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="panel-fade-in flex min-h-0 flex-1 flex-col gap-2.5 p-4">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    {bases.length > 1 ? (
                      <Tabs selectedKey={base} onSelectionChange={key => setBase(String(key))}>
                        <Tabs.ListContainer className="panel-tabs-fixed">
                          <Tabs.List aria-label="地址" className="w-fit *:h-6 *:w-fit *:px-2.5 *:text-xs *:font-normal *:data-[selected=true]:text-accent-foreground">
                            {bases.map((url, index) => (
                              <Tabs.Tab key={url} id={url}>
                                <span>{index ? url.replace(/^http:\/\//, '') : '本机'}</span>
                                <Tabs.Indicator className="bg-accent" />
                              </Tabs.Tab>
                            ))}
                          </Tabs.List>
                        </Tabs.ListContainer>
                      </Tabs>
                    ) : (
                      <span className="truncate font-mono text-xs text-muted">{scriptModel}</span>
                    )}
                    <Tabs selectedKey={platform} onSelectionChange={key => setPlatform(key as Platform)}>
                      <Tabs.ListContainer className="panel-tabs-fixed">
                        <Tabs.List aria-label="系统" className="w-fit *:h-6 *:w-fit *:px-2.5 *:text-xs *:font-normal *:data-[selected=true]:text-accent-foreground">
                          <Tabs.Tab id="windows"><span>Windows</span><Tabs.Indicator className="bg-accent" /></Tabs.Tab>
                          <Tabs.Tab id="unix"><span>macOS · Linux</span><Tabs.Indicator className="bg-accent" /></Tabs.Tab>
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-surface">
                    <pre
                      key={`${protocol}-${platform}-${base}`}
                      className="protocol-fade min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre p-3.5 font-mono text-xs leading-relaxed text-foreground [scrollbar-gutter:stable]"
                    >
                      {curlScript(platform, protocol, base, masked, scriptModel)}
                    </pre>
                  </div>
                </div>
              )}
            </section>
          </div>
        </Modal.Body>
      </Modal.Dialog>
    </Modal.Container>
  </Modal.Backdrop>;
}
