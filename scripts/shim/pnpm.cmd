@echo off
setlocal
set "REPO_ROOT=%~dp0..\.."
set "NODE_EXE=%~dp0..\..\..\tools\node-v22.9.0-win-x64\node.exe"
set "PNPM_CLI=%REPO_ROOT%\.tooling\pnpm\node_modules\pnpm\bin\pnpm.cjs"
if not exist "%NODE_EXE%" (
  echo portable Node 22.9.0 is missing: %NODE_EXE% 1>&2
  exit /b 1
)
if not exist "%PNPM_CLI%" (
  echo local pnpm 9.15.0 is missing; run scripts\bootstrap-pnpm.ps1 1>&2
  exit /b 1
)
"%NODE_EXE%" "%PNPM_CLI%" %*
exit /b %ERRORLEVEL%
