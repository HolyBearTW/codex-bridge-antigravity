param(
    [string]$PowertoolsSource,
    [string]$FastSource,
    [string]$AgyPath = 'agy'
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$nodeRuntime = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$agyExecutable = (Get-Command $AgyPath -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$codexCommand = (Get-Command codex -ErrorAction Stop | Select-Object -First 1).Source
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$pluginDirectory = Join-Path $env:USERPROFILE '.gemini\config\plugins'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$backupDirectory = Join-Path $project "backups\agy-plugins-$stamp"
New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
foreach ($config in @(
    @{ Path = (Join-Path $codexDirectory 'config.toml'); Backup = 'codex-config.toml' },
    @{ Path = (Join-Path $env:USERPROFILE '.gemini\config\config.json'); Backup = 'gemini-config.json' }
)) {
    if (Test-Path -LiteralPath $config.Path) {
        Copy-Item -LiteralPath $config.Path -Destination (Join-Path $backupDirectory $config.Backup)
    }
}
Write-Output "Configuration backups: $backupDirectory"

# Upstream installers discover agy through PATH. Use the same CLI as the bridge.
$previousPath = $env:PATH
$env:PATH = (Split-Path -Parent $agyExecutable) + [IO.Path]::PathSeparator + $env:PATH
try {
    foreach ($plugin in @(
        @{ Name = 'agy-powertools'; Repository = 'https://github.com/WhiteBr1ck/agy-powertools.git'; Source = $PowertoolsSource },
        @{ Name = 'agy-fast'; Repository = 'https://github.com/INK-Q/agy-fast.git'; Source = $FastSource }
    )) {
        $source = $plugin.Source
        if (!$source) {
            $source = Join-Path $project "work\agy-plugins\$stamp\$($plugin.Name)"
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $source) | Out-Null
            & git clone --depth 1 $plugin.Repository $source
            if ($LASTEXITCODE -ne 0) { throw "Could not download $($plugin.Name)" }
        }
        $source = (Resolve-Path -LiteralPath $source).Path
        if ($plugin.Name -eq 'agy-powertools') {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $source 'install.ps1')
        } else {
            & $nodeRuntime (Join-Path $source 'scripts\install.mjs') install --no-acp
        }
        if ($LASTEXITCODE -ne 0) { throw "Upstream installer failed: $($plugin.Name)" }
    }

    # The bridge delegates tools to Codex, so expose the accelerator on that host too.
    $fastDirectory = Join-Path $pluginDirectory 'agy-fast'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'agy-fast-codex.local.md') -Destination (Join-Path $fastDirectory 'rules\codex-bridge.local.md') -Force
    foreach ($name in @('agy-powertools', 'agy-fast')) {
        & $agyExecutable plugin validate (Join-Path $pluginDirectory $name) --strict
        if ($LASTEXITCODE -ne 0) { throw "Plugin validation failed: $name" }
        & $agyExecutable plugin enable $name
        if ($LASTEXITCODE -ne 0) { throw "Could not enable $name" }
    }
    & $codexCommand mcp add agy-fast -- $nodeRuntime (Join-Path $fastDirectory 'dist\mcp-server.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not register agy-fast with Codex' }
    & $codexCommand mcp get agy-fast --json
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify the Codex MCP configuration' }
    & $agyExecutable plugin list --json
    if ($LASTEXITCODE -ne 0) { throw 'Could not list the installed plugins' }
} finally {
    $env:PATH = $previousPath
}
Write-Output 'Plugins installed and enabled. If the MCP tools have not appeared in Codex, start a new session. Reopen Antigravity to load Powertools.'
