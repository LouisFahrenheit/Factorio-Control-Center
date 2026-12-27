@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
for %%D in ("%SCRIPT_DIR%\..") do set "FCC_DIR=%%~fD"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"

set "NSSM_EXE=%SCRIPT_DIR%\nssm\nssm.exe"
set "SERVICE_NAME=FactorioControlCenter"

if not defined NODE_EXE if defined FCC_NODE_EXE set "NODE_EXE=%FCC_NODE_EXE%"
if not defined NODE_EXE if exist "%FCC_DIR%\runtime\node.exe" set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
if not defined NODE_EXE set "NODE_EXE=node"

set "NEST_PORT=8080"
if exist "%FCC_DIR%\package.json" (
    for /f "usebackq delims=" %%P in (`"%NODE_EXE%" "%SCRIPT_DIR%\read-bind-port.mjs" 2^>nul`) do set "NEST_PORT=%%P"
)

set "STOPPED=0"

sc query "%SERVICE_NAME%" | findstr /I "RUNNING" >nul 2>&1
if not errorlevel 1 (
    echo Stopping Windows service ^(waiting for running Factorio saves^)...
    if exist "%NSSM_EXE%" (
        "%NSSM_EXE%" stop "%SERVICE_NAME%" >nul 2>&1
    )
    sc stop "%SERVICE_NAME%" >nul 2>&1
    for /L %%W in (1,1,40) do (
        sc query "%SERVICE_NAME%" | findstr /I "STOPPED" >nul 2>&1
        if not errorlevel 1 goto :service_stopped
        timeout /t 1 /nobreak >nul 2>&1
    )
    :service_stopped
    echo Stopped Windows service.
    set "STOPPED=1"
)

for /f "tokens=5" %%I in ('netstat -ano ^| findstr "LISTENING" ^| findstr /C:":%NEST_PORT% "') do (
    set "IS_FCC="
    for /f "usebackq delims=" %%M in (`powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter 'ProcessId = %%I' -ErrorAction SilentlyContinue; if ($p -and $p.Name -ieq 'node.exe' -and ($p.CommandLine -match 'dist[/\\]main' -or ($p.CommandLine -and $p.CommandLine.IndexOf($env:FCC_DIR, [System.StringComparison]::OrdinalIgnoreCase) -ge 0))) { 'YES' }" 2^>nul`) do (
        if "%%M"=="YES" set "IS_FCC=1"
    )
    if defined IS_FCC (
        echo Stopping FCC panel process on port %NEST_PORT% - PID %%I...
        taskkill /PID %%I >nul 2>&1
        for /L %%W in (1,1,40) do (
            tasklist /FI "PID eq %%I" /NH 2>nul | findstr /I "node.exe" >nul 2>&1
            if errorlevel 1 goto :pid_stopped_%%I
            timeout /t 1 /nobreak >nul 2>&1
        )
        taskkill /PID %%I /T /F >nul 2>&1
        :pid_stopped_%%I
        set "STOPPED=1"
    )
)

if "%STOPPED%"=="1" (
    echo Done.
) else (
    echo Panel is not running.
)

exit /b 0
