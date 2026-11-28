param([switch]$Apply,[string]$Reason='model_catalog_code_reload',[string]$LogRelativePath='outputs\compaction-accounting\deployment.json',[int]$PollMilliseconds=1000)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$providerPath='C:\Users\HolyBear\.codex\config.toml'
$providerHash=(Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash
$health=Invoke-RestMethod -Uri 'http://127.0.0.1:17842/healthz' -TimeoutSec 5
if(!$health.ok -or !$health.pid -or !$health.lifecycle) {throw 'Bridge lifecycle telemetry unavailable'}
$worker=Get-CimInstance Win32_Process -Filter ('ProcessId='+$health.pid)
$supervisor=Get-CimInstance Win32_Process -Filter ('ProcessId='+$worker.ParentProcessId)
if(!$worker.CommandLine.Contains((Join-Path $project 'src\cli.mjs')) -or !$supervisor.CommandLine.Contains((Join-Path $project 'src\supervisor.mjs'))) {throw 'Unexpected Bridge process identities'}
$result=[ordered]@{applied=$false;reason=$Reason;oldWorker=$worker.ProcessId;watchdog=$supervisor.ProcessId;providerSha256=$providerHash;active=$health.lifecycle}
if(!$Apply) { [pscustomobject]$result; return }
$deadline=(Get-Date).AddSeconds(60)
while($health.lifecycle.active_model_requests -gt 0 -or $health.lifecycle.active_http_requests -gt 0) {
    if((Get-Date) -ge $deadline) {throw 'Bridge remains busy; no process was stopped'}
    Start-Sleep -Milliseconds $PollMilliseconds
    $health=Invoke-RestMethod -Uri 'http://127.0.0.1:17842/healthz' -TimeoutSec 5
    if($health.pid -ne $worker.ProcessId) {throw 'Worker changed while waiting; no process was stopped'}
}
$log=Join-Path $project $LogRelativePath
$result.startedAt=(Get-Date).ToString('o')
$result.activeBeforeReload=$health.lifecycle
$result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $log -Encoding utf8
# A code reload is a maintenance action. Keep the existing watchdog and its hidden launcher running.
Stop-Process -Id $worker.ProcessId
$deadline=(Get-Date).AddSeconds(35)
do {
    Start-Sleep -Milliseconds 500
    try { $health=Invoke-RestMethod -Uri 'http://127.0.0.1:17842/healthz' -TimeoutSec 5 }
    catch { $health=$null }
} while((!$health.ok -or $health.pid -eq $worker.ProcessId) -and (Get-Date) -lt $deadline)
if(!$health.ok -or $health.pid -eq $worker.ProcessId) {throw 'Replacement worker did not pass health verification; inspect supervisor.log'}
if((Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash -ne $providerHash) {throw 'Provider settings changed during reload'}
$result.applied=$true
$result.newWorker=$health.pid
$result.completedAt=(Get-Date).ToString('o')
$result.health=$health
$result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $log -Encoding utf8
[pscustomobject]$result
