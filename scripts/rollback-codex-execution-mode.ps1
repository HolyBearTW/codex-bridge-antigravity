param([switch]$Restore)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$backup=Join-Path $project 'backups\2026-11-18-codex-execution-mode'
$manifest=Get-Content -LiteralPath (Join-Path $backup 'manifest.json') -Raw | ConvertFrom-Json
foreach($entry in $manifest.files) {
    $source=Join-Path $backup $entry.path
    if((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) {throw ('Backup hash mismatch: '+$entry.path)}
}
if($Restore) {
    $archive=Join-Path $project ('backups\before-codex-execution-mode-rollback-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    foreach($entry in $manifest.files) {
        $destination=Join-Path $archive $entry.path
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $project $entry.path) -Destination $destination
        Copy-Item -LiteralPath (Join-Path $backup $entry.path) -Destination (Join-Path $project $entry.path) -Force
    }
}
[pscustomobject]@{Valid=$true;Restored=[bool]$Restore;ProviderConfigModified=$false;ServiceRestarted=$false;Backup=$backup}
