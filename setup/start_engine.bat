@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0bootstrap.ps1" %*
set "result=%errorlevel%"
if not "%result%"=="0" echo Setup failed with exit code %result%.
pause
exit /b %result%
