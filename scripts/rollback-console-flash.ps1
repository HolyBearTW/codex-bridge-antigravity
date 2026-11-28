param([switch]$Restore)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$backup = Join-Path $project 'backups\2026-11-14-console-flash-fix'
$manifest = Get-Content -LiteralPath (Join-Path $backup 'manifest.json') -Raw | ConvertFrom-Json
foreach ($name in @('agy.mjs', 'models.mjs')) {
    $source = Join-Path $backup ('src\' + $name)
    $expected = $manifest.files | Where-Object { $_.Path -eq $source }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $expected.Hash) {
        throw "Backup hash mismatch: $name"
    }
    if ($Restore) { Copy-Item -LiteralPath $source -Destination (Join-Path $project ('src\' + $name)) }
}
if ($Restore) {
    Get-CimInstance -ClassName Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -like "*$project\src\cli.mjs serve*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction Stop }
}
[pscustomobject]@{ Valid = $true; Restored = [bool]$Restore; Backup = $backup; ProviderConfigModified = $false }
