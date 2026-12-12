param(
  [string]$Destination = "artifacts\npm"
)

$repoRoot = Split-Path -Parent $PSScriptRoot
$nodeDir = 'E:\AppDev\tools\node-v22.9.0-win-x64'
$node = Join-Path $nodeDir 'node.exe'
if (-not (Test-Path -LiteralPath $node)) { throw "portable Node 22.9.0 is missing: $node" }

$env:Path = "$nodeDir;$env:Path"
$destinationPath = [IO.Path]::GetFullPath((Join-Path $repoRoot $Destination))
New-Item -ItemType Directory -Force -Path $destinationPath | Out-Null

# pnpm pack resolves workspace:* to the published package versions in the
# packed manifest. This keeps development links local while producing tarballs
# that npm can install after the packages are published (or from local files).
$withNode = Join-Path $repoRoot 'scripts\with-node.ps1'
$packages = @('contracts', 'core', 'indexer', 'server', 'cli', 'web')
foreach ($name in $packages) {
  $packagePath = Join-Path $repoRoot "packages\$name"
  & $withNode pnpm --dir $packagePath pack --pack-destination $destinationPath
  if ($LASTEXITCODE -ne 0) { throw "pnpm pack failed for $name with exit code $LASTEXITCODE" }
}

Write-Output "npm_artifacts=$destinationPath"
