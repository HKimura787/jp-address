param(
  [switch]$RunAll,
  [string]$Upstream = 'E:\AppDev\japanese-addresses-v2'
)

$nodeDir = 'E:\AppDev\tools\node-v22.9.0-win-x64'
$npm = Join-Path $nodeDir 'npm.cmd'
if (-not (Test-Path -LiteralPath $npm)) { throw "portable npm for Node 22.9.0 is missing: $npm" }
if (-not (Test-Path -LiteralPath (Join-Path $Upstream 'package.json'))) { throw "upstream repository not found: $Upstream" }

$statusBefore = @(git -c "safe.directory=$Upstream" -C $Upstream status --short)
if ($statusBefore.Count -gt 0) { throw "upstream has unexpected changes; refusing to run: $($statusBefore -join '; ')" }
$commit = git -c "safe.directory=$Upstream" -C $Upstream rev-parse HEAD
Write-Output "upstream_commit=$commit"
Write-Output "node=$(& (Join-Path $nodeDir 'node.exe') --version)"
Write-Output "npm=$(& $npm --version)"

if (-not $RunAll) {
  Write-Output 'status-only: pass -RunAll explicitly after confirming data volume and network access'
  exit 0
}

$shimDir = Join-Path $PSScriptRoot 'shim'
$env:Path = "$shimDir;$nodeDir;$env:Path"
Push-Location $Upstream
try {
  & $npm run run:all
  if ($LASTEXITCODE -ne 0) { throw "upstream run:all failed with exit code $LASTEXITCODE" }
} finally { Pop-Location }

$statusAfter = @(git -c "safe.directory=$Upstream" -C $Upstream status --short)
if ($statusAfter.Count -gt 0) { throw "upstream changed during generation; inspect and restore only with owner approval: $($statusAfter -join '; ')" }
Write-Output 'upstream_status_after=clean'

