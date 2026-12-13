@echo off
setlocal DisableDelayedExpansion
set "ps=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "ps=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%ps%" (
    echo [ERROR] Windows PowerShell 5.1 was not found.
    exit /b 1
)
cd /d "%SystemRoot%" || exit /b 1
rem Close the batch context before the worker deletes this file.
(goto) 2>nul & "%ps%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\uninstall.ps1" -ProjectRoot "%~dp0."
