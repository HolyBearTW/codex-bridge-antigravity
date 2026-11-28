param([switch]$Restore)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$backup=Join-Path $project 'backups\2026-11-18-reasoning-control'
$manifest=Get-Content -LiteralPath (Join-Path $backup 'manifest.json') -Raw | ConvertFrom-Json
$relative='src/server.mjs'
$source=Join-Path $backup $relative
$expected=$manifest.files | Where-Object path -eq $relative
if(!$expected -or (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected.sha256) {throw 'Backup hash mismatch'}
if($Restore) {
    $archive=Join-Path $project ('backups\before-reasoning-control-rollback-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    New-Item -ItemType Directory -Path $archive -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $project $relative) -Destination (Join-Path $archive 'server.mjs')
    Copy-Item -LiteralPath $source -Destination (Join-Path $project $relative) -Force
}
[pscustomobject]@{Valid=$true;Restored=[bool]$Restore;ProviderConfigModified=$false;ServiceRestarted=$false;Backup=$backup}
