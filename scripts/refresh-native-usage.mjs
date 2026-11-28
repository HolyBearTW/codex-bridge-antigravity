import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { zstdDecompressSync } from 'node:zlib';

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const defaultHome = join(process.env.USERPROFILE, '.codex');
const defaultThread = '01a1d4dd-e5b0-73a3-bfb1-1f595fc96952';
const defaultCodex = join(defaultHome, 'packages/app-server-daemon/releases/0.169.0-x86_64-pc-windows-msvc/bin/codex.exe');
const defaultCatalog = join(project, 'outputs/compaction-accounting/official-models.json');
const hash = value => createHash('sha256').update(value).digest('hex');

// The caller must stop writers to this home first. The CLI enforces this for the real home.
// Tests use a private copy. No user/assistant/tool items or old usage records are rewritten.
export async function refreshNativeUsage({ home, threadId, codex = defaultCodex, catalogPath = defaultCatalog, backupDir }) {
  const databasePath = join(home, 'state_5.sqlite');
  const database = new DatabaseSync(databasePath, { readOnly: true });
  const beforeThread = database.prepare('SELECT * FROM threads WHERE id=?').get(threadId);
  database.close();
  assert(beforeThread, '找不到指定對話');
  assert.equal(beforeThread.model_provider, 'openai', '僅處理既有 OpenAI 原生對話');
  const rolloutPath = beforeThread.rollout_path;
  const original = readFileSync(rolloutPath);
  const rows = original.toString('utf8').trim().split('\n').map(JSON.parse);
  const previous = rows.findLast(r => r.type === 'event_msg' && r.payload.type === 'token_count' && r.payload.info?.last_token_usage);
  assert(previous, '找不到可更新的計數快照');
  assert.equal(previous.payload.info.last_usage_includes_reasoning, false, '快照已不是舊版非包含推理的計數，無須修復');
  const model = beforeThread.model || rows.findLast(r => r.type === 'turn_context')?.payload.model;
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  assert.equal(catalog.models.find(m => m.slug === model)?.use_responses_lite, true, '原生模型必須保留官方 Responses Lite 設定');
  const configPath = join(home, 'config.toml');
  const configHash = existsSync(configPath) ? hash(readFileSync(configPath)) : null;
  mkdirSync(backupDir, { recursive: false });
  copyFileSync(rolloutPath, join(backupDir, 'rollout.jsonl'));
  const stateFiles = readdirSync(home).filter(name => /^(?:state_5|thread_history_1)\.sqlite(?:-wal|-shm)?$/.test(name));
  for (const name of stateFiles) copyFileSync(join(home, name), join(backupDir, name));
  const manifest = { threadId, rolloutPath, originalBytes: original.length, originalSha256: hash(original), configHash, stateFiles, startedAt: new Date().toISOString() };
  writeFileSync(join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  let countRequests = 0, countedUsage, gatewayError, child, lines, upstream, stderr = '';
  const events = [], pending = new Map(), sockets = new Set(), upstreamSockets = new Set();
  let nextId = 0;
  const gateway = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/responses', '計數維護不允許壓縮或其他 API');
      assert.equal(++countRequests, 1, '維護程序只允許一次不生成內容的計數');
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const request = JSON.parse((req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(raw) : raw).toString('utf8'));
      delete request.stream;
      const ws = upstream;
      await new Promise((resolveCount, rejectCount) => {
        const timer = setTimeout(() => { ws.close(); rejectCount(new Error('官方計數逾時')); }, 60_000);
        ws.addEventListener('error', event => { clearTimeout(timer); rejectCount(new Error('官方計數連線失敗：' + (event.error?.message || event.message || 'unknown'))); });
        ws.addEventListener('message', event => {
          const data = JSON.parse(event.data);
          if (data.type === 'error' || data.type === 'response.failed') {
            clearTimeout(timer); ws.close(); rejectCount(new Error('官方計數失敗：' + JSON.stringify(data.error || data.response?.error))); return;
          }
          if (data.type === 'response.completed') {
            clearTimeout(timer);
            countedUsage = data.response.usage;
            if (countedUsage?.output_tokens !== 0 || data.response.output?.length !== 0) {
              ws.close(); rejectCount(new Error('計數維護不得生成模型輸出')); return;
            }
            data.response.end_turn = true;
          }
          if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: ' + JSON.stringify(data) + '\n\n');
          if (data.type === 'response.completed') { res.end(); ws.close(); resolveCount(); }
        });
        ws.addEventListener('close', () => { upstreamSockets.delete(ws); if (!countedUsage) { clearTimeout(timer); rejectCount(new Error('官方計數提早斷線')); } });
        ws.send(JSON.stringify({ ...request, type: 'response.create', generate: false }));
      });
    } catch (error) {
      gatewayError ||= error;
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message, type: 'usage_refresh_failed' } }));
    }
  });
  gateway.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  // Native OpenAI starts with WebSocket; 426 selects its supported HTTP fallback.
  gateway.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  const stop = async () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('維護程序已結束')); }
    pending.clear();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close'); child.stdin.end(); child.kill(); await closed;
    }
    lines?.close();
    for (const ws of upstreamSockets) ws.close();
    for (const socket of sockets) socket.destroy();
    if (gateway.listening) await new Promise(done => gateway.close(done));
  };
  try {
    const auth = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'));
    const headers = { authorization: 'Bearer ' + auth.tokens.access_token, 'user-agent': 'codex_cli_rs/0.169.0', originator: 'codex_cli_rs', 'openai-beta': 'responses_websockets=2026-02-06' };
    if (auth.tokens.account_id) headers['chatgpt-account-id'] = auth.tokens.account_id;
    upstream = new WebSocket('wss://chatgpt.com/backend-api/codex/responses', { headers });
    upstreamSockets.add(upstream);
    await new Promise((ready, reject) => {
      const timer = setTimeout(() => reject(new Error('官方計數連線逾時')), 15_000);
      upstream.addEventListener('open', () => { clearTimeout(timer); ready(); });
      upstream.addEventListener('error', event => { clearTimeout(timer); reject(new Error('官方計數連線失敗：' + (event.error?.message || event.message || 'unknown'))); });
    });
    const cache = structuredClone(previous);
    cache.timestamp = new Date().toISOString();
    const lastOrdinal = rows.findLast(r => Number.isInteger(r.ordinal))?.ordinal;
    if (lastOrdinal !== undefined) cache.ordinal = lastOrdinal + 1;
    for (const key of Object.keys(cache.payload.info.last_token_usage)) cache.payload.info.last_token_usage[key] = 0;
    cache.payload.info.last_usage_includes_reasoning = null;
    cache.payload.rate_limits = null;
    appendFileSync(rolloutPath, (original.at(-1) === 10 ? '' : '\n') + JSON.stringify(cache) + '\n');
    const baseUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
    const overrides = [
      'model_provider="openai"', `model=${JSON.stringify(model)}`,
      `openai_base_url=${JSON.stringify(baseUrl)}`,
      `model_catalog_json=${JSON.stringify(catalogPath.replaceAll('\\', '/'))}`,
      'model_post_turn_compact_threshold_percent=0', 'features.hooks=false', 'features.multi_agent=false',
    ];
    child = spawn(codex, [...overrides.flatMap(value => ['-c', value]), 'app-server'], {
      env: { ...process.env, CODEX_HOME: home }, cwd: beforeThread.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => { for (const request of pending.values()) request.reject(error); });
    child.once('close', code => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('原生程序已退出：' + code)); } pending.clear(); });
    lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      const event = JSON.parse(line);
      if (event.id !== undefined && !event.method) {
        const request = pending.get(event.id); pending.delete(event.id);
        if (request) { clearTimeout(request.timer); if (event.error) request.reject(new Error(JSON.stringify(event.error))); else request.resolve(event.result); }
      } else if (event.id !== undefined) {
        child.stdin.write(JSON.stringify({ id: event.id, error: { code: -32601, message: '計數維護禁止呼叫工具' } }) + '\n');
      } else events.push(event);
    });
    const rpc = (method, params) => new Promise((resolveRpc, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' 逾時')); }, 60_000);
      pending.set(id, { resolve: resolveRpc, reject, timer }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
    await rpc('initialize', { clientInfo: { name: 'native_usage_refresh', version: '1' }, capabilities: { experimentalApi: true } });
    child.stdin.write('{"method":"initialized","params":{}}\n');
    await rpc('thread/resume', { threadId, model });
    const turn = (await rpc('turn/start', { threadId, input: [], effort: beforeThread.reasoning_effort || undefined })).turn;
    const deadline = Date.now() + 90_000;
    let completed;
    while (!(completed = events.find(e => e.method === 'turn/completed' && e.params.turn.id === turn.id))) {
      if (gatewayError) throw gatewayError;
      if (Date.now() > deadline) throw new Error('等待計數維護完成逾時');
      await new Promise(done => setTimeout(done, 25));
    }
    if (gatewayError) throw gatewayError;
    assert.equal(completed.params.turn.status, 'completed', JSON.stringify(completed.params.turn.error));
    assert.equal(countRequests, 1);
    await stop();
    const saved = readFileSync(rolloutPath);
    assert(saved.subarray(0, original.length).equals(original), '原始對話必須逐位元組保留');
    const appended = saved.subarray(original.length).toString('utf8').trim().split('\n').map(JSON.parse);
    writeFileSync(join(backupDir, 'verification.json'), JSON.stringify({ countedUsage, appended: appended.map(r => ({ type: r.type, payloadType: r.payload.type, role: r.payload.role, ordinal: r.ordinal })) }, null, 2));
    // Resume may reinject AGENTS/environment context using user-role messages.
    // An empty input must not create an actual userMessage item or any model/tool output.
    assert(!events.some(e => e.params?.item?.type === 'userMessage'), '維護不得新增使用者輸入');
    assert(!appended.some(r => r.type === 'compacted' || r.type === 'response_item' && !(r.payload.type === 'additional_tools' || r.payload.type === 'message' && ['user', 'developer', 'system'].includes(r.payload.role))), '維護不得壓縮或新增助理、工具輸出');
    const latest = appended.findLast(r => r.type === 'event_msg' && r.payload.type === 'token_count' && r.payload.info?.last_token_usage);
    assert.equal(latest?.payload.info.last_usage_includes_reasoning, true);
    assert.equal(latest.payload.info.last_token_usage.total_tokens, countedUsage.total_tokens);
    assert.equal(latest.payload.info.model_context_window, previous.payload.info.model_context_window);
    assert.equal(existsSync(configPath) ? hash(readFileSync(configPath)) : null, configHash);
    const check = new DatabaseSync(databasePath, { readOnly: true });
    const afterThread = check.prepare('SELECT * FROM threads WHERE id=?').get(threadId); check.close();
    for (const key of ['model_provider', 'cwd', 'sandbox_policy', 'approval_mode', 'model', 'reasoning_effort']) assert.equal(afterThread[key], beforeThread[key], key + ' 不得變更');
    const result = { status: 'PASS', threadId, backupDir, previousTokens: previous.payload.info.last_token_usage.total_tokens,
      tokens: countedUsage.total_tokens, outputTokens: countedUsage.output_tokens, includesReasoning: true,
      contextWindow: latest.payload.info.model_context_window, compactions: 0, addedMessages: 0,
      preservedOriginalBytes: original.length, configHash, completedAt: new Date().toISOString() };
    writeFileSync(join(backupDir, 'result.json'), JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    await stop();
    copyFileSync(join(backupDir, 'rollout.jsonl'), rolloutPath);
    for (const name of readdirSync(home).filter(name => /^(?:state_5|thread_history_1)\.sqlite(?:-wal|-shm)?$/.test(name))) unlinkSync(join(home, name));
    for (const name of stateFiles) copyFileSync(join(backupDir, name), join(home, name));
    writeFileSync(join(backupDir, 'failure.json'), JSON.stringify({ error: error.message, rolledBack: true, stderr: stderr.slice(-6000) }, null, 2));
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' }, thread: { type: 'string', default: defaultThread } } });
  const processes = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "@(Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | Where-Object { $_.CommandLine -match '\\bapp-server\\b' } | Select-Object ProcessId,ParentProcessId) | ConvertTo-Json -Compress"], { encoding: 'utf8', windowsHide: true }) || '[]');
  if (!values.apply) {
    console.log(JSON.stringify({ mode: 'inspect', threadId: values.thread, runningNativeServers: processes, ready: processes.length === 0, action: '需先關閉 Codex，再加 --apply 執行；不會變更正式 Provider 或容量設定' }));
  } else {
    assert.equal([processes].flat().length, 0, 'Codex 仍在執行；請先結束其他任務並關閉 Codex，避免與正式對話同時寫入');
    const backupDir = join(project, 'backups', 'native-usage-refresh-' + new Date().toISOString().replaceAll(/[:.]/g, '-'));
    console.log(JSON.stringify(await refreshNativeUsage({ home: defaultHome, threadId: values.thread, backupDir })));
  }
}
