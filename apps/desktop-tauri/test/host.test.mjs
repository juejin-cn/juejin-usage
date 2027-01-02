import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile, access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runtimeUrl = process.env.TUD_TEST_HOST_PATH ? pathToFileURL(resolve(process.env.TUD_TEST_HOST_PATH)).href : new URL('../dist/host/runtime.js', import.meta.url).href;
const SIDECAR_READY_TIMEOUT_MS = process.platform === 'win32' ? 45_000 : 20_000;
const HOST_TEST_TIMEOUT_MS = SIDECAR_READY_TIMEOUT_MS + 15_000;
const fixture = `
import {boot, shutdown} from ${JSON.stringify(runtimeUrl)};
import {readFile} from 'node:fs/promises';
if (process.env.TUD_TEST_TRAE_QUOTA) {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith('https://api-sg-central.trae.ai/trae/api/v1/pay/')) throw new Error('Unexpected fixture request');
    if (url.endsWith('/user_current_entitlement_list')) return Response.json(JSON.parse(process.env.TUD_TEST_TRAE_QUOTA));
    if (url.endsWith('/query_user_usage_group_by_session')) return Response.json({total:1, user_usage_group_by_sessions:[{
      session_id:'fixture-session', usage_time:Math.floor(Date.now()/1000), model_name:'fixture-model', dollar_float:0.25,
      extra_info:{input_token:1000,output_token:20,cache_read_token:100,cache_write_token:0}
    }]});
    throw new Error('Unexpected Trae fixture endpoint');
  };
}
const syncAllFn = process.env.TUD_TEST_SYNC_ROW ? async () => {
  const row=JSON.parse(await readFile(process.env.TUD_TEST_SYNC_ROW,'utf8'));
  return [{source:row.source,eventsParsed:1,filesProcessed:1,bucketsWritten:1,writtenBuckets:[row]}];
} : process.env.TUD_TEST_SYNC_FAIL ? async () => {
  throw new Error(process.env.TUD_TEST_SYNC_FAIL);
} : process.env.TUD_TEST_SYNC_ERROR ? async () => ([{
  source: 'trae', eventsParsed: 0, filesProcessed: 0, bucketsWritten: 0, writtenBuckets: [],
  error: process.env.TUD_TEST_SYNC_ERROR,
}]) : process.env.TUD_TEST_SYNC_SKIP ? async () => ([{
  source: 'cursor', eventsParsed: 0, filesProcessed: 0, bucketsWritten: 0, writtenBuckets: [],
  skipped: true, error: process.env.TUD_TEST_SYNC_SKIP,
}]) : undefined;
const stop = async (code = 0) => { await shutdown(); process.exit(code); };
process.on('SIGTERM', () => void stop());
process.stdin.resume(); process.stdin.on('end', () => void stop());
boot({dataDir: process.env.TUD_DATA_DIR, sync:false, pricing:false, registerHooks:false, evictAutostart:false,syncAllFn}).catch(async error => {console.error(error.message); await stop(1);});
`;
async function start(t, dir, extraEnv = {}) {
  const child = spawn(process.env.TUD_TEST_NODE_BIN || process.execPath, ['--input-type=module', '-e', fixture], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, TUD_DATA_DIR: dir, JUSAGE_CONFIG_HOME: join(dir, 'identity'), ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Sidecar timeout: ${stderr}`)), SIDECAR_READY_TIMEOUT_MS);
    let output = '';
    child.stdout.on('data', data => {
      output += data;
      const match = /^PORT=(\d+)$/m.exec(output);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`Sidecar exit ${code}: ${stderr}`)); });
  });
  return { child, ready };
}

test('desktop owner serves the existing local API and releases ownership on EOF', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-tauri-'));
  const { child, ready } = await start(t, dir, {TUD_HOST_KEY:'packaged-pets'});
  const port = await ready;
  assert.ok(port > 0 && port !== 8452);
  const origin = `http://127.0.0.1:${port}`;
  assert.deepEqual(await (await fetch(`${origin}/health`)).json(), { ok: true });
  const config = await (await fetch(`${origin}/functions/tud-config`)).json();
  assert.equal(config.success, true);
  const saved = await (await fetch(`${origin}/functions/tud-config`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ juejin: { enabled: false } }),
  })).json();
  assert.equal(saved.success, true); assert.equal(saved.data.juejin.enabled, false);
  const summary = await (await fetch(`${origin}/functions/tud-account-usage-summary`)).json();
  assert.equal(summary.success, true);
  assert.equal((await fetch(`${origin}/functions/tud-desktop-pets`)).status,403);
  if(process.env.TUD_TEST_HOST_PATH) {
    const pets=await (await fetch(`${origin}/functions/tud-desktop-pets`,{headers:{'x-tud-host-key':'packaged-pets'}})).json();
    assert.equal(pets.success,true);assert.equal(pets.data.pets.length,3);
  }
  // Native proxy requests carry no browser Origin; existing subscription
  // protection still rejects a cross-site request before reading credentials.
  const subscription = await fetch(`${origin}/functions/tud-subscription/unknown`);
  assert.equal(subscription.status, 404);
  const forbidden = await fetch(`${origin}/functions/tud-subscription/codex`, {headers:{origin:'https://example.com'}});
  assert.equal(forbidden.status, 403);
  const owner = JSON.parse(await readFile(join(dir, 'tud.pid'), 'utf8'));
  assert.equal(owner.kind, 'desktop'); assert.equal(owner.pid, child.pid);
  // A second client cannot kill the healthy desktop owner.
  const second = await start(t, dir);
  await assert.rejects(second.ready, /已有桌面客户端/);
  assert.equal(JSON.parse(await readFile(join(dir, 'tud.pid'), 'utf8')).pid, child.pid);
  assert.equal((await fetch(`${origin}/health`)).status, 200);
  const exited = once(child, 'exit');
  child.stdin.end();
  assert.equal((await exited)[0], 0);
  await assert.rejects(access(join(dir, 'tud.pid')));
});

test('startup failure after claiming owner cleans up the pid file', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-tauri-fail-'));
  // Existing server options reject an out-of-range port after runtime setup.
  const { ready } = await start(t, dir, { TUD_SIDECAR_PORT: '99999' });
  await assert.rejects(ready, /port|range/i);
  await assert.rejects(access(join(dir, 'tud.pid')));
});

test('desktop host takes over a CLI owner without binding the CLI panel port', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-tauri-cli-'));
  const cli = spawn(process.execPath, ['--input-type=module', '-e', `
    import { writeRuntimeOwner } from '@juejin-opensource/jusage-core';
    await writeRuntimeOwner({pid:process.pid,kind:'cli'}, process.env.TUD_DATA_DIR);
    process.stdout.write('READY\\n'); process.stdin.resume();
  `], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, TUD_DATA_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (cli.exitCode === null && cli.signalCode === null) cli.kill('SIGKILL'); });
  await once(cli.stdout, 'data');
  const cliExited = once(cli, 'exit');
  const { child, ready } = await start(t, dir);
  const port = await ready;
  await cliExited;
  assert.notEqual(port, 8452);
  const owner = JSON.parse(await readFile(join(dir, 'tud.pid'), 'utf8'));
  assert.equal(owner.kind, 'desktop'); assert.equal(owner.pid, child.pid);
  const heartbeat = JSON.parse(await readFile(join(dir, 'tud.heartbeat'), 'utf8'));
  assert.equal(heartbeat.pid, child.pid); assert.equal(heartbeat.kind, 'desktop');
  const exit = once(child, 'exit'); child.stdin.end();
  assert.equal((await exit)[0], 0);
  await assert.rejects(access(join(dir, 'tud.pid')));
});

test('browser callback persists association and emits a credential-free host event', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-login-'));
  const {child,ready}=await start(t,dir,{TUD_HOST_KEY:'integration-native-key'});
  const port=await ready, origin=`http://127.0.0.1:${port}`;
  // Keep the API's automatic post-association upload inside this isolated host.
  await fetch(`${origin}/functions/tud-config`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({juejin:{enabled:false,apiUrl:origin}})});
  let output=''; child.stdout.on('data',data=>{output+=data;});
  const created=await fetch(`${origin}/functions/tud-desktop-login?target=${encodeURIComponent('https://juejin.cn/aiusage/dashboard?login_from_client=desktop')}`,{method:'POST',headers:{'x-tud-host-key':'integration-native-key'}});
  assert.equal(created.status,200);
  const {url}=await created.json();
  const browser=await fetch(url,{redirect:'manual'});
  const cookie=browser.headers.get('set-cookie').split(';')[0];
  const callback=await fetch(`${origin}/?user_id=jau.synthetic-integration&origin_user_id=123&user_name=Tester`,{headers:{cookie}});
  assert.equal(callback.status,200);
  const config=await (await fetch(`${origin}/functions/tud-config`)).json();
  assert.equal(config.data.juejin.userId,'jau.synthetic-integration');
  assert.equal(config.data.juejin.originUserId,'123');
  // stdout notification is sent before the callback response completes.
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.match(output,/JUEJIN_LINKED/); assert.equal(output.includes('jau.synthetic-integration'),false);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
});

test('a fresh sidecar reclaims stale ownership after its predecessor crashes', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-crash-'));
  const first=await start(t,dir);await first.ready;
  const old=once(first.child,'exit');first.child.kill('SIGKILL');await old;
  const second=await start(t,dir);const port=await second.ready;
  const owner=JSON.parse(await readFile(join(dir,'tud.pid'),'utf8'));
  assert.equal(owner.pid,second.child.pid);assert.equal(owner.kind,'desktop');
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status,200);
  const exit=once(second.child,'exit');second.child.stdin.end();assert.equal((await exit)[0],0);
  await assert.rejects(access(join(dir,'tud.pid')));
});

test('Rust pilot publishes refreshed daily snapshots and removes them on shutdown', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const {appendBuckets} = await import('@juejin-opensource/jusage-core');
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-read-'));
  const path=join(dir,'native-read.json');
  const update=join(dir,'sync-row.json');
  const row={hour_start:new Date().toISOString(),source:'codex',model:'fixture-unknown',project:'fixture',input_tokens:10,output_tokens:2,cached_input_tokens:0,cache_creation_input_tokens:0,reasoning_output_tokens:0,total_tokens:12,conversation_count:1};
  await appendBuckets(dir,[row]);
  const {child,ready}=await start(t,dir,{TUD_API_ENGINE:'rust',TUD_READ_SNAPSHOT:path,TUD_READ_SESSION:'read-test-session',TUD_HOST_KEY:'host-key-secret',TUD_TEST_SYNC_ROW:update});
  const port=await ready;
  let syncOutput='';child.stdout.on('data',data=>{syncOutput+=data;});
  let snapshot=JSON.parse(await readFile(path,'utf8'));
  assert.equal(snapshot.session,'read-test-session');
  assert.equal(JSON.stringify(snapshot).includes('host-key-secret'),false);
  assert.equal(snapshot.rows[0].tokens,12);
  await appendBuckets(dir,[{...row,input_tokens:20,total_tokens:22}]);
  await writeFile(update,JSON.stringify({...row,input_tokens:20,total_tokens:22}));
  const sync=await fetch(`http://127.0.0.1:${port}/functions/tud-trigger-sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'codex'})});
  assert.equal(sync.status,200);
  snapshot=JSON.parse(await readFile(path,'utf8'));
  assert.equal(snapshot.rows[0].tokens,22);
  const daily=await(await fetch(`http://127.0.0.1:${port}/functions/tud-usage-daily?days=1`)).json();
  assert.equal(daily.data.days[0].tokens,22);
  await new Promise(resolve=>setTimeout(resolve,20));
  const feedback=syncOutput.split('\n').filter(line=>line.startsWith('SYNCED=')).map(line=>JSON.parse(line.slice(7))).filter(Boolean);
  assert.deepEqual(feedback,[{addedTokens:10,isDailyRecord:false,activeStreakDays:1}]);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
  await assert.rejects(access(path));
});

for (const engine of ['node','rust']) {
  test(`${engine} sync feedback includes historical backfill and does not repeat an unchanged increment`, { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
    const {appendBuckets} = await import('@juejin-opensource/jusage-core');
    const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-feedback-'));
    const update=join(dir,'sync-row.json');
    const row={hour_start:new Date(Date.now()-86400000).toISOString(),source:'codex',model:'fixture-unknown',project:'fixture',input_tokens:10,output_tokens:2,cached_input_tokens:0,cache_creation_input_tokens:0,reasoning_output_tokens:0,total_tokens:12,conversation_count:1};
    await appendBuckets(dir,[row]);
    const {child,ready}=await start(t,dir,{TUD_API_ENGINE:engine,TUD_READ_SNAPSHOT:join(dir,'native-read.json'),TUD_READ_SESSION:'feedback-test',TUD_TEST_SYNC_ROW:update});
    const port=await ready;
    let output='';child.stdout.on('data',data=>{output+=data;});
    const changed={...row,input_tokens:20,total_tokens:22};
    await appendBuckets(dir,[changed]);await writeFile(update,JSON.stringify(changed));
    const sync=()=>fetch(`http://127.0.0.1:${port}/functions/tud-trigger-sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'codex'})});
    assert.equal((await sync()).status,200);
    await new Promise(resolve=>setTimeout(resolve,20));
    const events=()=>output.split('\n').filter(line=>line.startsWith('SYNCED=')).map(line=>JSON.parse(line.slice(7)));
    assert.deepEqual(events().filter(Boolean),[{addedTokens:10,isDailyRecord:false,activeStreakDays:0}]);
    output='';assert.equal((await sync()).status,200);
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(events().some(Boolean),false);
    const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
  });
}


test('host reports failed sync rounds for widget freshness markers', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-sync-failed-'));
  const {child,ready}=await start(t,dir,{TUD_TEST_SYNC_FAIL:'磁盘不可用'});
  const port=await ready;
  let output='';child.stdout.on('data',data=>{output+=data;});
  const failed=await fetch(`http://127.0.0.1:${port}/functions/tud-trigger-sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'codex'})});
  assert.equal(failed.status,500);
  await new Promise(resolve=>setTimeout(resolve,20));
  const lines=output.split('\n');
  assert.ok(lines.includes('SYNCFAILED="磁盘不可用"'), output);
  assert.equal(lines.includes('SYNCOK'), false);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
});

test('host marks collector errors as failed sync rounds', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-sync-error-'));
  const {child,ready}=await start(t,dir,{TUD_TEST_SYNC_ERROR:'Trae 国际版登录已过期'});
  const port=await ready;
  let output='';child.stdout.on('data',data=>{output+=data;});
  const failed=await fetch(`http://127.0.0.1:${port}/functions/tud-trigger-sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'trae'})});
  assert.equal(failed.status,500);
  await new Promise(resolve=>setTimeout(resolve,20));
  const lines=output.split('\n');
  assert.ok(lines.includes('SYNCFAILED="trae: Trae 国际版登录已过期"'), output);
  assert.equal(lines.includes('SYNCOK'), false);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
});

test('host keeps benign collector skips as successful sync rounds', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-sync-skip-'));
  const {child,ready}=await start(t,dir,{TUD_TEST_SYNC_SKIP:'Cursor 未安装或未登录'});
  const port=await ready;
  let output='';child.stdout.on('data',data=>{output+=data;});
  const sync=await fetch(`http://127.0.0.1:${port}/functions/tud-trigger-sync`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'cursor'})});
  assert.equal(sync.status,200);
  await new Promise(resolve=>setTimeout(resolve,20));
  const lines=output.split('\n');
  assert.ok(lines.includes('SYNCOK'), output);
  assert.equal(lines.some(line=>line.startsWith('SYNCFAILED=')), false);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
});

test('host reports notify.signal collector failures for widget freshness markers', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jusage-tauri-sync-notify-'));
  const {child,ready}=await start(t,dir,{TUD_TEST_SYNC_ERROR:'Trae 国际版登录已过期'});
  await ready;
  let output='';child.stdout.on('data',data=>{output+=data;});
  await writeFile(join(dir,'notify.signal'), JSON.stringify({source:'trae'}));
  const deadline=Date.now()+5000;
  while(!output.includes('SYNCFAILED=') && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,40));
  assert.ok(output.split('\n').includes('SYNCFAILED="trae: Trae 国际版登录已过期"'), output);
  assert.equal(output.split('\n').includes('SYNCOK'), false);
  const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
});

test('Tauri sidecar exposes Trae quota and idempotent usage through the shared local API', { timeout: HOST_TEST_TIMEOUT_MS }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jusage-tauri-trae-'));
  const home = join(dir, 'trae'), storage = join(home, 'User', 'globalStorage');
  await mkdir(storage, { recursive:true });
  await writeFile(join(storage, 'storage.json'), JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': { token:'fixture-trae-token-not-a-real-credential', userId:'fixture-account' } }));
  const quota = { user_entitlement_pack_list: [{ entitlement_base_info:{product_type:1,product_extra:{subscription_extra:{quota:{basic_usage_limit:20}}}},usage:{basic_usage_amount:4}}] };
  const { child, ready } = await start(t, dir, { TRAE_HOME:home, HOME:dir, USERPROFILE:dir, APPDATA:dir, XDG_CONFIG_HOME:dir, TUD_TEST_TRAE_QUOTA:JSON.stringify(quota) });
  const port = await ready, origin = `http://127.0.0.1:${port}`;
  const snapshot = await (await fetch(`${origin}/functions/tud-subscription/trae`)).json();
  assert.equal(snapshot.success, true); assert.equal(snapshot.data.planLabel, 'Pro');
  assert.equal(snapshot.data.limits[0].usedPercent, 20);
  assert.ok(!JSON.stringify(snapshot).includes('fixture-trae-token'));
  const sync = () => fetch(`${origin}/functions/tud-trigger-sync`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'trae'})}).then(r=>r.json());
  const first = await sync();
  assert.equal(first.success,true); assert.equal(first.data.results[0].bucketsWritten,1);
  assert.equal((await sync()).data.results[0].bucketsWritten,0);
  const summary = await (await fetch(`${origin}/functions/tud-account-usage-summary`)).json();
  assert.equal(summary.data.totalTokens,1020); assert.equal(summary.data.totalCostUsd,0.25);
  const exited = once(child,'exit'); child.stdin.end(); assert.equal((await exited)[0],0);
  await rm(dir,{recursive:true,force:true});
});
