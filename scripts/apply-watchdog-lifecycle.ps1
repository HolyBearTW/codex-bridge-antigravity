param([switch]$Apply)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$bridgeHome = 'C:\Users\HolyBear\.codex\antigravity-bridge'
$providerPath = 'C:\Users\HolyBear\.codex\config.toml'
$taskName = 'CodexAntigravityBridge'
$task = Get-ScheduledTask -TaskName $taskName
$supervisor = Get-CimInstance Win32_Process -Filter 'ProcessId=2248'
$worker = Get-CimInstance Win32_Process -Filter 'ProcessId=56608'
if (!$supervisor -or !$worker -or !$supervisor.CommandLine.Contains((Join-Path $project 'src\supervisor.mjs')) -or !$worker.CommandLine.Contains((Join-Path $project 'src\cli.mjs'))) { throw 'The legacy process identities changed. Inspect the service again before applying this one-time update.' }
if ($worker.ParentProcessId -ne $supervisor.ProcessId) { throw 'Unexpected legacy process tree' }
if ($task.Actions.Execute -ne (Join-Path $project 'bin\bridge-service.exe')) { throw 'Unexpected scheduled-task launcher' }
$providerHash = (Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash
$expectedHash = (Get-Content -LiteralPath (Join-Path $project 'backups\2026-11-14-watchdog-lifecycle\manifest.json') -Raw | ConvertFrom-Json).providerSha256
if ($providerHash -ne $expectedHash) { throw 'Codex Provider settings changed since verification; inspect before deployment' }
$probe = [Net.Sockets.TcpClient]::new()
try {
    $probe.Connect('127.0.0.1',17842)
    $probePort = $probe.Client.LocalEndPoint.Port
    $stream = $probe.GetStream()
    $stream.ReadTimeout = 5000
    $bytes = [Text.Encoding]::ASCII.GetBytes("GET /healthz HTTP/1.1`r`nHost: 127.0.0.1`r`nConnection: keep-alive`r`n`r`n")
    $stream.Write($bytes,0,$bytes.Length)
    $buffer = [byte[]]::new(4096)
    [void]$stream.Read($buffer,0,$buffer.Length)
    # The Windows LISTEN table includes stale owners here; identify the worker using this fresh accepted connection.
    $acceptedBy = @(Get-NetTCPConnection -LocalPort 17842 -RemotePort $probePort -State Established | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($acceptedBy.Count -ne 1 -or $acceptedBy[0] -ne $worker.ProcessId) { throw 'Unexpected production connection owner' }
} finally { $probe.Dispose() }
$plan = [ordered]@{Applied=$false;Task=$taskName;OldSupervisor=$supervisor.ProcessId;OldWorker=$worker.ProcessId;ProviderSha256=$providerHash;Note='One-time legacy migration. Applying interrupts current connections because the old worker has no graceful shutdown channel. Run only in the agreed maintenance window.'}
if (!$Apply) { [pscustomobject]$plan; return }
$deploymentLog = Join-Path $project 'outputs\watchdog-lifecycle\deployment.json'
$plan.StartedAt = (Get-Date).ToString('o')
$plan | ConvertTo-Json | Set-Content -LiteralPath $deploymentLog -Encoding utf8
$wasEnabled = $task.Settings.Enabled
try {
    Disable-ScheduledTask -TaskName $taskName | Out-Null
    Stop-ScheduledTask -TaskName $taskName
    # Stop the suspended legacy supervisor first. Never resume its destructive health loop.
    Stop-Process -Id $supervisor.ProcessId -ErrorAction SilentlyContinue
    Stop-Process -Id $worker.ProcessId -ErrorAction SilentlyContinue
    Wait-Process -Id $supervisor.ProcessId,$worker.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
    Enable-ScheduledTask -TaskName $taskName | Out-Null
    Start-ScheduledTask -TaskName $taskName
    $deadline = (Get-Date).AddSeconds(65)
    $healthy = $false
    do {
        Start-Sleep -Milliseconds 500
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:17842/healthz' -TimeoutSec 5
            $healthy = $health.service -eq 'codex-bridge-antigravity' -and $health.pid -ne $worker.ProcessId -and $null -ne $health.lifecycle -and !$health.lifecycle.draining
        } catch { $healthy = $false }
    } while (!$healthy -and (Get-Date) -lt $deadline)
    if (!$healthy) { throw 'New worker did not pass its health check; inspect supervisor.log and service.error.log' }
    if ((Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash -ne $providerHash) { throw 'Codex Provider hash changed during deployment' }
    $plan.Applied = $true
    $plan.NewWorker = $health.pid
    $plan.CompletedAt = (Get-Date).ToString('o')
    $plan.Health = $health
} finally {
    if ($wasEnabled) { Enable-ScheduledTask -TaskName $taskName | Out-Null }
    $plan | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $deploymentLog -Encoding utf8
}
[pscustomobject]$plan
