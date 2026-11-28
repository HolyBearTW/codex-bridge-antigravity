param(
    [string]$BackupDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'backups\2026-11-14-workspace-context-fix'),
    [switch]$RestoreExactSnapshot
)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$bridgeHome = 'C:\Users\HolyBear\.codex\antigravity-bridge'
foreach ($path in @('project\src\server.mjs', 'project\src\service.mjs', 'state\config.json', 'state\start-bridge.ps1', 'state\scheduled-task.xml')) {
    if (!(Test-Path -LiteralPath (Join-Path $BackupDirectory $path))) { throw "Missing backup: $path" }
}
if (!$RestoreExactSnapshot) {
    [pscustomobject]@{ Valid = $true; BackupDirectory = $BackupDirectory; RestoreSwitch = '-RestoreExactSnapshot'; Note = 'Exact rollback also restores the previous, overly broad AGY cwd. Codex Provider settings are never restored by this script.' }
    return
}
$providerPath = 'C:\Users\HolyBear\.codex\config.toml'
$providerHash = (Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash
$supervisorPath = Join-Path $project 'src\supervisor.mjs'
$supervisors = @(Get-CimInstance Win32_Process -Filter 'Name="node.exe"' | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains($supervisorPath)
} | Select-Object -ExpandProperty ProcessId)
Stop-ScheduledTask -TaskName 'CodexAntigravityBridge'
foreach ($processId in $supervisors) {
    if (Get-Process -Id $processId -ErrorAction SilentlyContinue) { & taskkill.exe /PID $processId /T /F | Out-Null }
}
$source = Join-Path $BackupDirectory 'project'
foreach ($folder in @('src', 'test', 'windows', 'bin', 'scripts')) {
    $sourceFolder = Join-Path $source $folder
    if (!(Test-Path -LiteralPath $sourceFolder)) { continue }
    foreach ($file in Get-ChildItem -LiteralPath $sourceFolder -File -Recurse) {
        $relative = $file.FullName.Substring($source.Length + 1)
        $destination = [IO.Path]::GetFullPath((Join-Path $project $relative))
        if (!$destination.StartsWith($project + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Rollback target outside project' }
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
    }
}
Copy-Item -LiteralPath (Join-Path $BackupDirectory 'state\config.json') -Destination (Join-Path $bridgeHome 'config.json') -Force
Copy-Item -LiteralPath (Join-Path $BackupDirectory 'state\start-bridge.ps1') -Destination (Join-Path $bridgeHome 'start-bridge.ps1') -Force
$taskXml = Get-Content -LiteralPath (Join-Path $BackupDirectory 'state\scheduled-task.xml') -Raw
Register-ScheduledTask -TaskName 'CodexAntigravityBridge' -Xml $taskXml -Force | Out-Null
Start-ScheduledTask -TaskName 'CodexAntigravityBridge'
if ((Get-FileHash -LiteralPath $providerPath -Algorithm SHA256).Hash -ne $providerHash) { throw 'Codex Provider config changed during rollback' }
Write-Output 'Previous source, bridge config and login task restored. Codex Provider config preserved.'
