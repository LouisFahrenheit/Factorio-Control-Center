@echo off
setlocal EnableExtensions

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
for %%I in ("%SCRIPT_DIR%\..") do set "FCC_DIR=%%~fI"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"
set "FCC_ROOT_DIR=%FCC_DIR%"
if not defined NODE_ENV set "NODE_ENV=production"

cd /d "%FCC_DIR%"

call "%SCRIPT_DIR%\check-node.bat"
if errorlevel 1 exit /b 1

if not exist "%FCC_DIR%\dist\main.js" (
    echo ERROR: dist\main.js not found. Run from a release bundle or build first.
    exit /b 1
)

"%NODE_EXE%" dist\main.js
