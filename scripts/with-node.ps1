param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$Command,
  [Parameter(ValueFromRemainingArguments = $true, Position = 1)]
  [string[]]$Arguments
)

$repoRoot = Split-Path -Parent $PSScriptRoot
$nodeDir = 'E:\AppDev\tools\node-v22.9.0-win-x64'
$node = Join-Path $nodeDir 'node.exe'
if (-not (Test-Path -LiteralPath $node)) { throw "portable Node 22.9.0 is missing: $node" }

# npm lifecycle scripts in japanese-addresses-v2 invoke Unix `mv`. Keep the
# shim local to this process; no upstream source or lockfile is changed.
$shimDir = Join-Path $repoRoot 'scripts\shim'
$env:Path = "$shimDir;$nodeDir;$env:Path"
$taskTemp = Join-Path $repoRoot '.tmp'
New-Item -ItemType Directory -Force -Path $taskTemp | Out-Null
$env:TEMP = $taskTemp
$env:TMP = $taskTemp

# The managed workspace exposes pnpm through a launcher that points at its
# bundled Node runtime. Invoke pnpm's entrypoint with the pinned runtime so
# pnpm itself and every lifecycle child use Node 22.9.0 as well.
if ($Command -eq 'pnpm' -or $Command -eq 'pnpm.cmd') {
  $localPnpmCli = Join-Path $repoRoot '.tooling\pnpm\node_modules\pnpm\bin\pnpm.cjs'
  if (Test-Path -LiteralPath $localPnpmCli) {
    & $node $localPnpmCli @Arguments
    exit $LASTEXITCODE
  }
  $pnpmCommand = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
  if ($pnpmCommand) {
    $dependenciesRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $pnpmCommand.Source))
    $pnpmCli = Join-Path $dependenciesRoot 'node\node_modules\pnpm\bin\pnpm.mjs'
    if (Test-Path -LiteralPath $pnpmCli) {
      & $node $pnpmCli @Arguments
      exit $LASTEXITCODE
    }
  }
}

$commandPath = if ([IO.Path]::IsPathRooted($Command)) { $Command } elseif ($Command -eq 'npm' -or $Command -eq 'npm.cmd') { Join-Path $nodeDir 'npm.cmd' } else { Join-Path $nodeDir $Command }
if (-not (Test-Path -LiteralPath $commandPath)) { $commandPath = $Command }
& $commandPath @Arguments
exit $LASTEXITCODE
