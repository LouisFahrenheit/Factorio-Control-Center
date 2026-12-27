@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
for %%I in ("%SCRIPT_DIR%\..") do set "FCC_DIR=%%~fI"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"

set "REQUIRED_MAJOR=24"
set "PREFER_SYSTEM=0"
set "MODE=auto"

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--prefer-system" (
    set "PREFER_SYSTEM=1"
    shift /1
    goto parse_args
)
if /I "%~1"=="--release" (
    set "MODE=release"
    shift /1
    goto parse_args
)
if /I "%~1"=="--dev" (
    set "MODE=dev"
    shift /1
    goto parse_args
)
if /I "%~1"=="--quiet" (
    shift /1
    goto parse_args
)
shift /1
goto parse_args

:args_done

set "EXACT_MAJOR=0"
if /I "%MODE%"=="release" (
    set "EXACT_MAJOR=1"
) else if /I "%MODE%"=="auto" (
    if exist "%FCC_DIR%\client\dist\index.html" if not exist "%FCC_DIR%\client\package.json" (
        set "EXACT_MAJOR=1"
    )
)

set "NODE_EXE="
set "BUNDLED_NODE=0"
if defined FCC_NODE_EXE goto use_fcc_node_exe
if exist "%FCC_DIR%\runtime\node.exe" (
    set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
    set "BUNDLED_NODE=1"
    goto node_located
)
goto find_system_node

:use_fcc_node_exe
if not exist "%FCC_NODE_EXE%" (
    echo ERROR: FCC_NODE_EXE points to a missing file: %FCC_NODE_EXE%
    exit /b 1
)
set "NODE_EXE=%FCC_NODE_EXE%"
goto node_located

:find_system_node

if not defined NODE_EXE if "%PREFER_SYSTEM%"=="1" (
    if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
)

if not defined NODE_EXE (
    for /f "delims=" %%N in ('where node 2^>nul') do (
        if not defined NODE_EXE set "NODE_EXE=%%N"
    )
)

if not defined NODE_EXE (
    if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
)

:node_located
if not defined NODE_EXE (
    echo ERROR: Node.js %REQUIRED_MAJOR% not found.
    echo Install Node.js %REQUIRED_MAJOR% via winget:
    echo   winget install OpenJS.NodeJS.%REQUIRED_MAJOR%
    echo Or download from: https://nodejs.org/
    exit /b 1
)

set "NODE_VER_RAW="
for /f "usebackq delims=" %%V in (`"%NODE_EXE%" -v 2^>nul`) do (
    if not defined NODE_VER_RAW set "NODE_VER_RAW=%%V"
)

if not defined NODE_VER_RAW (
    echo ERROR: Could not determine Node.js version from "%NODE_EXE%".
    exit /b 1
)

set "NODE_VER=%NODE_VER_RAW%"
if /I "!NODE_VER:~0,1!"=="v" set "NODE_VER=!NODE_VER:~1!"

set "NODE_MAJOR="
for /f "tokens=1 delims=." %%M in ("!NODE_VER!") do set "NODE_MAJOR=%%M"

echo(!NODE_MAJOR!| findstr /r "^[0-9][0-9]*$" >nul 2>&1
if errorlevel 1 (
    echo ERROR: Could not parse Node.js version "!NODE_VER_RAW!" from "%NODE_EXE%".
    exit /b 1
)

if !NODE_MAJOR! LSS %REQUIRED_MAJOR% (
    echo ERROR: Unsupported Node.js version !NODE_VER_RAW! ^("%NODE_EXE%"^).
    echo Factorio Control Center requires Node.js %REQUIRED_MAJOR% ^(v%REQUIRED_MAJOR%.x^).
    echo Install or upgrade via winget:
    echo   winget install OpenJS.NodeJS.%REQUIRED_MAJOR%
    echo Or download from: https://nodejs.org/
    exit /b 1
)

if "%EXACT_MAJOR%"=="1" if "%BUNDLED_NODE%"=="0" if not "!NODE_MAJOR!"=="%REQUIRED_MAJOR%" (
    echo ERROR: Incompatible Node.js version !NODE_VER_RAW! ^("%NODE_EXE%"^).
    echo This release archive bundles native modules ^(better-sqlite3^) built for Node.js %REQUIRED_MAJOR%.x ABI.
    echo Install Node.js %REQUIRED_MAJOR% via winget:
    echo   winget install OpenJS.NodeJS.%REQUIRED_MAJOR%
    echo Or download from: https://nodejs.org/
    exit /b 1
)

endlocal & set "NODE_EXE=%NODE_EXE%" & set "NODE_VERSION=%NODE_VER_RAW%" & set "NODE_MAJOR=%NODE_MAJOR%" & set "FCC_BUNDLED_NODE=%BUNDLED_NODE%"
exit /b 0
