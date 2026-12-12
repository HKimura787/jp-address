@echo off
setlocal
if "%~1"=="" exit /b 2
if "%~2"=="" exit /b 2
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Move-Item -LiteralPath '%~1' -Destination '%~2' -Force" >nul
set "rc=%ERRORLEVEL%"
endlocal & exit /b %rc%
