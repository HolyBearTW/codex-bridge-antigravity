param([switch]$Restore)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$backup=Join-Path $project 'backups\2026-11-14-compaction-accounting'
$manifest=Get-Content -LiteralPath (Join-Path $backup 'manifest.json') -Raw | ConvertFrom-Json
foreach($relative in @('src\models.mjs','test\bridge.test.mjs')) {
    $source=Join-Path $backup $relative
    $expected=$manifest.files | Where-Object Path -eq $source
    if(!$expected -or (Get-FileHash -LiteralPath $source).Hash -ne $expected.Hash) {throw ('Backup hash mismatch: '+$relative)}
}
if($Restore) {
    $archive=Join-Path $project ('backups\before-compaction-rollback-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    foreach($relative in @('src\models.mjs','test\bridge.test.mjs')) {
        $destination=Join-Path $archive $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $project $relative) -Destination $destination
        Copy-Item -LiteralPath (Join-Path $backup $relative) -Destination (Join-Path $project $relative) -Force
    }
}
[pscustomobject]@{valid=$true;restored=[bool]$Restore;providerConfigModified=$false;serviceRestarted=$false;backup=$backup;note='Restore changes source only. Reload the Bridge when idle to activate it; the old metadata override and premature compaction behavior will return.'}
