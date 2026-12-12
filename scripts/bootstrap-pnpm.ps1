$repoRoot = Split-Path -Parent $PSScriptRoot
$nodeDir = 'E:\AppDev\tools\node-v22.9.0-win-x64'
$npm = Join-Path $nodeDir 'npm.cmd'
if (-not (Test-Path -LiteralPath $npm)) { throw "portable Node 22.9.0 npm is missing: $npm" }
$cache = Join-Path $repoRoot '.npm-cache'
$prefix = Join-Path $repoRoot '.tooling\pnpm'
$cli = Join-Path $prefix 'node_modules\pnpm\bin\pnpm.cjs'
if (-not (Test-Path -LiteralPath $cli)) {
  & $npm --cache $cache --prefix $prefix install --no-save --ignore-scripts 'pnpm@9.15.0'
  if ($LASTEXITCODE -ne 0) { throw "pnpm bootstrap failed with exit code $LASTEXITCODE" }
}
& $nodeDir\node.exe $cli --version
