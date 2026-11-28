import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshNativeUsage } from './refresh-native-usage.mjs';

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
// The GUI launcher uses this only to choose its log path; do not pass it to Codex.
delete process.env.CODEX_ANTIGRAVITY_HOME;
const output = join(project, 'outputs/compaction-accounting');
const requestPath = join(output, 'maintenance-request.json');
const request = JSON.parse(readFileSync(requestPath, 'utf8'));
if (process.argv.includes('--inspect')) { console.log(JSON.stringify(request)); process.exit(0); }
assert.equal(request.approved, true, '缺少使用者同意');
assert(!request.consumedAt, '這次維護已經執行過');
request.consumedAt = new Date().toISOString();
writeFileSync(requestPath, JSON.stringify(request, null, 2));
const resultPath = join(output, 'native-usage-deployment.json');
const result = { startedAt: new Date().toISOString(), status: 'RUNNING', bridgePid: request.bridgePid, threadId: request.threadId };
const save = () => writeFileSync(resultPath, JSON.stringify(result, null, 2));
const shell = command => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true });
save();
try {
  // The user explicitly approved closing Codex and interrupting its other tasks.
  // This task runs under the existing Windows GUI launcher, outside Codex's process tree.
  const closed = JSON.parse(shell(`
    $ErrorActionPreference='Stop'
    $apps=@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | Where-Object { $_.ExecutablePath -eq '${request.appPath.replaceAll("'", "''")}' })
    $appIds=@($apps | ForEach-Object { $_.ProcessId })
    $roots=@($apps | Where-Object { $_.ParentProcessId -notin $appIds })
    foreach($entry in $roots) { $process=Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue; if($process) { [void]$process.CloseMainWindow() } }
    Start-Sleep -Seconds 3
    foreach($entry in $apps) { Stop-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue }
    $servers=@(Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object { $_.CommandLine -match '\\bapp-server\\b' })
    foreach($entry in $servers) { Stop-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue }
    $deadline=(Get-Date).AddSeconds(10)
    do {
      $remaining=@(Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object { $_.CommandLine -match '\\bapp-server\\b' })
      if($remaining.Count) { Start-Sleep -Milliseconds 300 }
    } while($remaining.Count -and (Get-Date) -lt $deadline)
    if($remaining.Count) { throw 'Codex 原生程序仍在寫入，停止維護' }
    [pscustomobject]@{appPids=$appIds;nativePids=@($servers | ForEach-Object { $_.ProcessId })} | ConvertTo-Json -Compress
  `));
  result.closed = closed; save();
  const home = join(process.env.USERPROFILE, '.codex');
  const hash = createHash('sha256').update(readFileSync(join(home, 'config.toml'))).digest('hex');
  assert.equal(hash.toUpperCase(), request.providerSha256, '正式設定與已驗證版本不同，停止維護');
  const backupDir = join(project, 'backups', 'native-usage-refresh-' + new Date().toISOString().replaceAll(/[:.]/g, '-'));
  result.refresh = await refreshNativeUsage({ home, threadId: request.threadId, backupDir });
  const health = await (await fetch('http://127.0.0.1:17842/healthz', { signal: AbortSignal.timeout(5000) })).json();
  assert.equal(health.ok, true); assert.equal(health.pid, request.bridgePid, 'Bridge 程序不應被這次維護重啟');
  result.health = { ok: health.ok, pid: health.pid, cwd: health.cwd };
  result.status = 'PASS';
} catch (error) {
  result.status = 'FAIL'; result.error = error.message;
} finally {
  result.completedAt = new Date().toISOString(); save();
  appendFileSync(join(output, 'REPORT.md'), `\n\n正式對話快照維護：${result.status}（${result.completedAt}）。詳見 native-usage-deployment.json。\n`);
  // Shell activation reopens the same installed desktop app; no console is created.
  const launch = spawn('explorer.exe', ['shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App'], { windowsHide: true, detached: true, stdio: 'ignore' });
  launch.unref();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const gui = shell(`@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | Where-Object { $_.ExecutablePath -eq '${request.appPath.replaceAll("'", "''")}' }).Count`).trim();
    if (Number(gui) > 0) { result.desktopReopened = true; break; }
    await new Promise(done => setTimeout(done, 500));
  }
  if (!result.desktopReopened) result.desktopReopened = false;
  save();
}
console.log(JSON.stringify(result));
process.exitCode = result.status === 'PASS' && result.desktopReopened ? 0 : 1;
