$temp = Join-Path ([IO.Path]::GetTempPath()) ("jp-address-mv-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  $source = Join-Path $temp 'source.txt'
  $dest = Join-Path $temp 'nested\dest.txt'
  $sourceSecond = Join-Path $temp 'source-second.txt'
  $destSecond = Join-Path $temp 'nested\dest-second.txt'
  New-Item -ItemType Directory -Path (Split-Path $dest) | Out-Null
  Set-Content -LiteralPath $source -Value 'ok' -NoNewline
  Set-Content -LiteralPath $sourceSecond -Value 'ok-second' -NoNewline
  & (Join-Path $PSScriptRoot 'shim\mv.cmd') $source $dest
  & (Join-Path $PSScriptRoot 'shim\mv.cmd') $sourceSecond $destSecond
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dest) -or (Get-Content -LiteralPath $dest -Raw) -ne 'ok' -or -not (Test-Path -LiteralPath $destSecond) -or (Get-Content -LiteralPath $destSecond -Raw) -ne 'ok-second') { throw 'mv shim failed' }
  Write-Output 'mv-shim=pass'
} finally { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
