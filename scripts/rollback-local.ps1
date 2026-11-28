param(
    [string]$BackupDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'backups\2026-11-13-before-repair'),
    [switch]$RestoreCodexConfig,
    [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
$state = Get-Content -LiteralPath (Join-Path $BackupDirectory 'state.json') -Raw | ConvertFrom-Json
foreach ($name in @('config.json', 'config.toml', 'start-bridge.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $BackupDirectory $name))) { throw "Missing backup: $name" }
}
if (!(Test-Path -LiteralPath $state.archivedCliPath)) { throw 'The archived bridge source is missing' }
if ($ValidateOnly) {
    [pscustomobject]@{ Valid = $true; BackupDirectory = $BackupDirectory; PreviousSource = $state.archivedCliPath }
    return
}
$project = Split-Path -Parent $PSScriptRoot
$supervisorPath = Join-Path $project 'src\supervisor.mjs'
$supervisors = @(Get-CimInstance Win32_Process -Filter 'Name="node.exe"' | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains($supervisorPath)
} | Select-Object -ExpandProperty ProcessId)
Stop-ScheduledTask -TaskName 'CodexAntigravityBridge' -ErrorAction SilentlyContinue
foreach ($processId in $supervisors) {
    if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
        & taskkill.exe /PID $processId /T /F | Out-Null
    }
}
Unregister-ScheduledTask -TaskName 'CodexAntigravityBridge' -Confirm:$false -ErrorAction SilentlyContinue
Copy-Item -LiteralPath (Join-Path $BackupDirectory 'config.json') -Destination (Join-Path $state.bridgeHome 'config.json') -Force
$previousBootstrap = Get-Content -LiteralPath (Join-Path $BackupDirectory 'start-bridge.ps1') -Raw
$previousBootstrap.Replace($state.previousCliPath, $state.archivedCliPath) |
    Set-Content -LiteralPath (Join-Path $state.bridgeHome 'start-bridge.ps1') -Encoding UTF8
$runPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ($state.runValue) {
    Set-ItemProperty -LiteralPath $runPath -Name 'CodexAntigravityBridge' -Value $state.runValue
} else {
    Remove-ItemProperty -LiteralPath $runPath -Name 'CodexAntigravityBridge' -ErrorAction SilentlyContinue
}
if ($RestoreCodexConfig) {
    Copy-Item -LiteralPath (Join-Path $BackupDirectory 'config.toml') -Destination $state.codexConfigPath -Force
}
if ($state.scheduledTaskXml) {
    Register-ScheduledTask -TaskName 'CodexAntigravityBridge' -Xml $state.scheduledTaskXml -Force | Out-Null
    Start-ScheduledTask -TaskName 'CodexAntigravityBridge'
} else {
    # Launch the previous source without allocating a terminal; restore its startup entry separately.
    $previousEntry = Join-Path $BackupDirectory 'start-previous.mjs'
    $previousCli = ConvertTo-Json -InputObject $state.archivedCliPath -Compress
    "import {pathToFileURL} from 'node:url'; process.argv = [process.execPath, $previousCli, 'serve']; await import(pathToFileURL($previousCli));" |
        Set-Content -LiteralPath $previousEntry -Encoding UTF8
    $arguments = '"' + $state.nodePath + '" "' + $previousEntry + '" "' + $state.bridgeHome + '"'
    Start-Process -FilePath (Join-Path $project 'bin\bridge-service.exe') -ArgumentList $arguments -WindowStyle Hidden | Out-Null
}
Write-Output 'Previous bridge settings and startup restored. Project files and backups retained.'
