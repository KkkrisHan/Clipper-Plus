@echo off
if "!"=="" goto delayed
setlocal DisableDelayedExpansion
set "delayed="
goto paths

:delayed
setlocal DisableDelayedExpansion
set "delayed=1"

:paths
set "ps=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "ps=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%ps%" (
    echo [ERROR] Windows PowerShell 5.1 was not found.
    exit /b 1
)
set "batch=%~f0"
set "entry=%~dp0setup\uninstall.ps1"
set "terminal="
if not "%~1"=="--from-terminal" goto escape
if not "%~2"=="" goto escape
if [%2]==[] set "terminal=-FromTerminal"

:escape
rem Closing the batch restores the caller's delayed expansion setting.
if not defined delayed goto launch
if "%batch:!=%"=="%batch%" goto launch
set "batch=%batch:^=^^%"
set "batch=%batch:!=^!%"
set "entry=%entry:^=^^%"
set "entry=%entry:!=^!%"

:launch
rem Close the batch context before the worker deletes this file.
(goto) 2>nul & "%ps%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%entry%" -BatchPath "%batch%" %terminal%
