@echo off
setlocal EnableExtensions

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
set "FCC_DIR=%SCRIPT_DIR%\.."
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"
set "WEB_LOG=%FCC_DIR%\logs\web_panel.log"
set "SVC_OUT=%FCC_DIR%\logs\service.stdout.log"
set "SVC_ERR=%FCC_DIR%\logs\service.stderr.log"
set "FOUND=0"
if not defined NODE_EXE if defined FCC_NODE_EXE set "NODE_EXE=%FCC_NODE_EXE%"
if not defined NODE_EXE if exist "%FCC_DIR%\runtime\node.exe" set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
if not defined NODE_EXE set "NODE_EXE=node"

chcp 65001 >nul

if exist "%SVC_OUT%" (
    set "FOUND=1"
    echo.
    echo === service.stdout.log ===
    echo.
    "%NODE_EXE%" "%SCRIPT_DIR%\read-panel-log.mjs" "%SVC_OUT%"
)

if exist "%SVC_ERR%" (
    for %%A in ("%SVC_ERR%") do if %%~zA GTR 0 (
        set "FOUND=1"
        echo.
        echo === service.stderr.log ===
        echo.
        "%NODE_EXE%" "%SCRIPT_DIR%\read-panel-log.mjs" "%SVC_ERR%"
    )
)

if exist "%WEB_LOG%" (
    set "FOUND=1"
    echo.
    echo === web_panel.log ===
    echo.
    "%NODE_EXE%" "%SCRIPT_DIR%\read-panel-log.mjs" "%WEB_LOG%"
)

if "%FOUND%"=="0" (
    echo.
    echo No panel or service log files found in %FCC_DIR%\logs
    echo Start the panel first ^(option 1^) or install the service ^(option 3^).
    pause
    exit /b 1
)

echo.
pause
