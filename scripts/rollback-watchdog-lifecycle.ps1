param(
    [string]$BackupDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'backups\2026-11-14-watchdog-lifecycle'),
    [switch]$Restore
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath (Join-Path $BackupDirectory 'source-hashes.json') -Raw | ConvertFrom-Json
$restoreFiles = @('src\supervisor.mjs', 'src\server.mjs', 'src\cli.mjs', 'test\windows-stability.test.mjs')
$addedFiles = @('src\lifecycle.mjs', 'test\watchdog-lifecycle.test.mjs', 'test\fixtures\watchdog-worker.mjs')
foreach ($relative in $restoreFiles) {
    $source = Join-Path $BackupDirectory $relative
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing backup: $relative" }
    if ($relative.StartsWith('src\')) {
        $expected = $manifest | Where-Object { (Split-Path -Leaf $_.Path) -eq (Split-Path -Leaf $relative) }
        if (!$expected -or (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $expected.Hash) { throw "Backup hash mismatch: $relative" }
    }
}
if (!$Restore) {
    [pscustomobject]@{Valid=$true;Restored=$false;Backup=$BackupDirectory;RestoreFiles=$restoreFiles;ArchiveAddedFiles=$addedFiles;ProviderConfigModified=$false;ServiceRestarted=$false}
    return
}
$archive = Join-Path $project ('backups\before-watchdog-rollback-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
foreach ($relative in ($restoreFiles + $addedFiles)) {
    $current = Join-Path $project $relative
    if (!(Test-Path -LiteralPath $current -PathType Leaf)) { continue }
    $saved = Join-Path $archive $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $saved) -Force | Out-Null
    if ($relative -in $addedFiles) { Move-Item -LiteralPath $current -Destination $saved }
    else { Copy-Item -LiteralPath $current -Destination $saved }
}
foreach ($relative in $restoreFiles) { Copy-Item -LiteralPath (Join-Path $BackupDirectory $relative) -Destination (Join-Path $project $relative) -Force }
[pscustomobject]@{Valid=$true;Restored=$true;Archive=$archive;ProviderConfigModified=$false;ServiceRestarted=$false;Note='Source restored on disk. Use a separate maintenance window to reload the service. The restored watchdog has the original 2.5-second restart behavior.'}
