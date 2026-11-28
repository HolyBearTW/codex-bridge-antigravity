param([switch]$Restore)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$backup=Join-Path $project 'backups\2026-11-15-previous-response-recovery'
$manifest=Get-Content -LiteralPath (Join-Path $backup 'manifest.json') -Raw | ConvertFrom-Json
$paths=@('src\server.mjs','test\bridge.test.mjs','scripts\reload-bridge-when-idle.ps1')
foreach($relative in $paths) {
    $source=Join-Path $backup $relative
    $expected=$manifest.files | Where-Object Path -eq $source
    if(!$expected -or (Get-FileHash -LiteralPath $source).Hash -ne $expected.Hash) {throw ('Backup hash mismatch: '+$relative)}
}
if($Restore) {
    $archive=Join-Path $project ('backups\before-native-reconnect-rollback-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    foreach($relative in $paths) {
        $destination=Join-Path $archive $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $project $relative) -Destination $destination
        Copy-Item -LiteralPath (Join-Path $backup $relative) -Destination (Join-Path $project $relative) -Force
    }
}
[pscustomobject]@{Valid=$true;Restored=[bool]$Restore;ProviderConfigModified=$false;ServiceRestarted=$false;Backup=$backup;Note='Restore source only; reload the idle Bridge to activate. The original previous_response_id failure behavior will return.'}
