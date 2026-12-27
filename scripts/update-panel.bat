@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "RELEASE_URL=https://github.com/LouisFahrenheit/Factorio-Control-Center/releases/latest/download/factorio-control-center-win.zip"

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
for %%I in ("%SCRIPT_DIR%\..") do set "FCC_DIR=%%~fI"
if "%FCC_DIR:~-1%"=="\" set "FCC_DIR=%FCC_DIR:~0,-1%"

set "OPT_YES=0"
set "OPT_QUIET=0"
set "OPT_NO_START=0"
set "OPT_DELETE_ARCHIVE=0"
set "OPT_RESTART_STANDALONE=0"
set "OPT_ARCHIVE="

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--help" goto show_usage
if /I "%~1"=="-h" goto show_usage
if "%~1"=="/?" goto show_usage
if /I "%~1"=="--yes" (
    set "OPT_YES=1"
    shift
    goto parse_args
)
if /I "%~1"=="-y" (
    set "OPT_YES=1"
    shift
    goto parse_args
)
if /I "%~1"=="--force" (
    set "OPT_YES=1"
    shift
    goto parse_args
)
if /I "%~1"=="--quiet" (
    set "OPT_QUIET=1"
    set "OPT_YES=1"
    shift
    goto parse_args
)
if /I "%~1"=="-q" (
    set "OPT_QUIET=1"
    set "OPT_YES=1"
    shift
    goto parse_args
)
if /I "%~1"=="--no-start" (
    set "OPT_NO_START=1"
    shift
    goto parse_args
)
if /I "%~1"=="--delete-archive" (
    set "OPT_DELETE_ARCHIVE=1"
    shift
    goto parse_args
)
if /I "%~1"=="--restart-standalone" (
    set "OPT_RESTART_STANDALONE=1"
    shift
    goto parse_args
)
if /I "%~1"=="--archive" goto opt_archive
echo ERROR: Unknown option: %~1
echo Run "update-panel.bat --help" for usage.
exit /b 1

:opt_archive
if "%~2"=="" (
    echo ERROR: Missing value for --archive.
    exit /b 1
)
set "OPT_ARCHIVE=%~2"
shift
shift
goto parse_args

:show_usage
echo.
echo Factorio Control Center - Update
echo.
echo Usage:
echo   update-panel.bat [options]
echo.
echo Options:
echo   --yes, -y, --force   Skip confirmation prompt
echo   --quiet, -q          Non-interactive mode with minimal output ^(implies --yes^)
echo   --archive ^<path^>     Update from a specific local .zip release archive
echo   --no-start           Do not restart the Windows service after updating
echo   --help, -h           Show this help message
echo.
exit /b 0

:args_done
set "NODE_EXE=node"
if exist "%SCRIPT_DIR%\check-node.bat" (
    call "%SCRIPT_DIR%\check-node.bat"
    if errorlevel 1 exit /b 1
) else if exist "%FCC_DIR%\runtime\node.exe" (
    set "NODE_EXE=%FCC_DIR%\runtime\node.exe"
)

set "CURRENT_VER=?"
for /f "usebackq delims=" %%V in (`"%NODE_EXE%" "%SCRIPT_DIR%\read-app-version.mjs" 2^>nul`) do set "CURRENT_VER=%%V"

if "%OPT_QUIET%"=="0" (
    echo.
    echo Factorio Control Center - update
    echo Current version: %CURRENT_VER%
    echo.
    echo WARNING: The panel will be stopped. data\ and .env are kept.
    echo          Back up data\ and .env before continuing.
    echo.
)

set "ARCHIVE="
set "ARCHIVE_SOURCE="
set "UPDATE_PLAN="

if defined OPT_ARCHIVE goto use_opt_archive
goto auto_find_archive

:use_opt_archive
if not exist "%OPT_ARCHIVE%" (
    echo ERROR: Archive not found: %OPT_ARCHIVE%
    exit /b 1
)
set "ARCHIVE=%OPT_ARCHIVE%"
set "ARCHIVE_SOURCE=local"
set "UPDATE_PLAN=Specified archive"
goto show_plan

:auto_find_archive

call :find_local_archive
if not errorlevel 1 goto show_plan

set "UPDATE_PLAN=GitHub download"
set "ARCHIVE_SOURCE=download"
set "ARCHIVE=%RELEASE_URL%"
goto show_plan

:find_local_archive
if exist "%FCC_DIR%\factorio-control-center-win.zip" (
    set "ARCHIVE=%FCC_DIR%\factorio-control-center-win.zip"
    set "ARCHIVE_SOURCE=local"
    set "UPDATE_PLAN=Local archive"
    exit /b 0
)
if exist "%FCC_DIR%\..\factorio-control-center-win.zip" (
    set "ARCHIVE=%FCC_DIR%\..\factorio-control-center-win.zip"
    set "ARCHIVE_SOURCE=local"
    set "UPDATE_PLAN=Local archive"
    exit /b 0
)
for /f "delims=" %%F in ('dir /b /O-D "%FCC_DIR%\factorio-control-center-*-win.zip" 2^>nul') do (
    set "ARCHIVE=%FCC_DIR%\%%F"
    set "ARCHIVE_SOURCE=local"
    set "UPDATE_PLAN=Local archive (legacy name)"
    exit /b 0
)
for /f "delims=" %%F in ('dir /b /O-D "%FCC_DIR%\..\factorio-control-center-*-win.zip" 2^>nul') do (
    set "ARCHIVE=%FCC_DIR%\..\%%F"
    set "ARCHIVE_SOURCE=local"
    set "UPDATE_PLAN=Local archive (legacy name)"
    exit /b 0
)
exit /b 1

:show_plan
if "%OPT_QUIET%"=="0" (
    echo Update source: !UPDATE_PLAN!
    echo   !ARCHIVE!
    echo.
)
if "%OPT_YES%"=="0" (
    set /p "CONFIRM=Start update? [y/N]: "
    if /I not "!CONFIRM!"=="y" (
        echo Update cancelled.
        exit /b 0
    )
    echo.
)

if /I "!ARCHIVE_SOURCE!"=="download" goto verify_download_archive
"%NODE_EXE%" "%SCRIPT_DIR%\verify-release-archive.mjs" --local "!ARCHIVE!"
if errorlevel 1 exit /b 1
goto archive_verified

:verify_download_archive
set "ARCHIVE=%TEMP%\fcc-update-download.zip"
if exist "!ARCHIVE!" del /f /q "!ARCHIVE!" >nul 2>&1
"%NODE_EXE%" "%SCRIPT_DIR%\verify-release-archive.mjs" --download "factorio-control-center-win.zip" "!ARCHIVE!"
if errorlevel 1 (
    if exist "!ARCHIVE!" del /f /q "!ARCHIVE!" >nul 2>&1
    echo Put factorio-control-center-win.zip next to the panel folder and retry.
    exit /b 1
)

:archive_verified

if "%OPT_QUIET%"=="0" (
    echo Using archive:
    echo   !ARCHIVE!
    echo.
)

set "STAGING=%TEMP%\fcc-update-%RANDOM%%RANDOM%"
mkdir "%STAGING%" 2>nul
if not exist "%STAGING%" (
    echo ERROR: Could not create temp folder.
    if /I "!ARCHIVE_SOURCE!"=="download" if exist "!ARCHIVE!" del /f /q "!ARCHIVE!" >nul 2>&1
    exit /b 1
)

if "%OPT_QUIET%"=="0" echo Extracting...
tar -xf "!ARCHIVE!" -C "%STAGING%"
set "TAR_ERR=!ERRORLEVEL!"
if /I "!ARCHIVE_SOURCE!"=="download" if exist "!ARCHIVE!" del /f /q "!ARCHIVE!" >nul 2>&1
if "%OPT_DELETE_ARCHIVE%"=="1" if exist "!ARCHIVE!" del /f /q "!ARCHIVE!" >nul 2>&1
if not "!TAR_ERR!"=="0" (
    echo ERROR: Could not extract archive.
    rmdir /s /q "%STAGING%" 2>nul
    exit /b 1
)

set "SRC=%STAGING%"
if not exist "%SRC%\dist\main.js" (
    for /d %%D in ("%STAGING%\*") do (
        if exist "%%D\dist\main.js" set "SRC=%%D"
    )
)
if not exist "%SRC%\dist\main.js" (
    echo ERROR: Invalid release archive ^(dist\main.js not found^).
    rmdir /s /q "%STAGING%" 2>nul
    exit /b 1
)

set "ARCHIVE_HAS_DEPS=0"
if exist "%SRC%\node_modules\better-sqlite3\package.json" set "ARCHIVE_HAS_DEPS=1"
set "BACKUP_DIR=%FCC_DIR%\.fcc-update-backup.old"

if "%OPT_QUIET%"=="1" (
    call "%SCRIPT_DIR%\stop-panel.bat" >nul
) else (
    call "%SCRIPT_DIR%\stop-panel.bat"
)

REM Keep swap, copy, dependency install, and rollback in one parenthesized block
REM so cmd.exe holds it in memory while scripts\update-panel.bat is replaced.
(
if "%OPT_QUIET%"=="0" echo Updating %FCC_DIR% ...
if exist "%FCC_DIR%\data\db\fcc_database.sqlite" (
    if not exist "%FCC_DIR%\data\db\snapshots" mkdir "%FCC_DIR%\data\db\snapshots"
    copy /Y "%FCC_DIR%\data\db\fcc_database.sqlite" "%FCC_DIR%\data\db\snapshots\fcc_database_pre_update.sqlite" >nul
    if "%OPT_QUIET%"=="0" echo   Created safety snapshot: fcc_database_pre_update.sqlite
)

set "UPDATE_FAILED=0"
set "COPY_STARTED=0"
set "EXIT_CODE=0"

if exist "%BACKUP_DIR%" rmdir /s /q "%BACKUP_DIR%" 2>nul
mkdir "%BACKUP_DIR%" 2>nul
if not exist "%BACKUP_DIR%" (
    echo ERROR: Could not create backup folder %BACKUP_DIR%.
    set "UPDATE_FAILED=1"
)

if "!UPDATE_FAILED!"=="0" (
    for /d %%D in ("%SRC%\*") do (
        set "ITEM=%%~nxD"
        set "SKIP=0"
        if /I "!ITEM!"=="data" set "SKIP=1"
        if /I "!ITEM!"=="logs" set "SKIP=1"
        if /I "!ITEM!"=="caddy" set "SKIP=1"
        if /I "!ITEM!"==".fcc-update-backup.old" set "SKIP=1"
        if "!SKIP!"=="0" if "!UPDATE_FAILED!"=="0" if exist "%FCC_DIR%\!ITEM!" (
            move /Y "%FCC_DIR%\!ITEM!" "%BACKUP_DIR%\!ITEM!" >nul
            if errorlevel 1 (
                echo ERROR: Could not back up directory !ITEM!.
                set "UPDATE_FAILED=1"
            )
        )
    )
)

if "!UPDATE_FAILED!"=="0" if "%ARCHIVE_HAS_DEPS%"=="0" if exist "%FCC_DIR%\node_modules" (
    move /Y "%FCC_DIR%\node_modules" "%BACKUP_DIR%\node_modules" >nul
    if errorlevel 1 (
        echo ERROR: Could not back up directory node_modules.
        set "UPDATE_FAILED=1"
    )
)

if "!UPDATE_FAILED!"=="0" (
    for %%F in ("%SRC%\*") do (
        set "ITEM=%%~nxF"
        set "SKIP=0"
        if /I "!ITEM!"==".env" set "SKIP=1"
        if "!SKIP!"=="0" if "!UPDATE_FAILED!"=="0" if exist "%FCC_DIR%\!ITEM!" (
            move /Y "%FCC_DIR%\!ITEM!" "%BACKUP_DIR%\!ITEM!" >nul
            if errorlevel 1 (
                echo ERROR: Could not back up file !ITEM!.
                set "UPDATE_FAILED=1"
            )
        )
    )
)

if "!UPDATE_FAILED!"=="0" (
    set "COPY_STARTED=1"
    robocopy "%SRC%" "%FCC_DIR%" /E /XD data logs caddy .fcc-update-backup.old /XF .env /NFL /NDL /NJH /NJS /nc /ns /np
    if errorlevel 8 (
        echo ERROR: Update copy failed.
        set "UPDATE_FAILED=1"
    )
)

if "!UPDATE_FAILED!"=="0" (
    if "%ARCHIVE_HAS_DEPS%"=="1" (
        if "%OPT_QUIET%"=="0" echo Dependencies already bundled in archive, skipping npm ci.
    ) else (
        pushd "%FCC_DIR%"
        if "%OPT_QUIET%"=="0" echo Installing dependencies...
        call npm ci --omit=dev --ignore-scripts
        if errorlevel 1 (
            echo ERROR: npm ci failed.
            set "UPDATE_FAILED=1"
        )
        popd
    )
)

if not "!UPDATE_FAILED!"=="0" (
    echo Rolling back to previous version...
    if "!COPY_STARTED!"=="1" (
        for /d %%D in ("%SRC%\*") do (
            set "ITEM=%%~nxD"
            set "SKIP=0"
            if /I "!ITEM!"=="data" set "SKIP=1"
            if /I "!ITEM!"=="logs" set "SKIP=1"
            if /I "!ITEM!"=="caddy" set "SKIP=1"
            if /I "!ITEM!"==".fcc-update-backup.old" set "SKIP=1"
            if "!SKIP!"=="0" if exist "%FCC_DIR%\!ITEM!" rmdir /s /q "%FCC_DIR%\!ITEM!" 2>nul
        )
        if "%ARCHIVE_HAS_DEPS%"=="0" if exist "%FCC_DIR%\node_modules" rmdir /s /q "%FCC_DIR%\node_modules" 2>nul
        for %%F in ("%SRC%\*") do (
            set "ITEM=%%~nxF"
            set "SKIP=0"
            if /I "!ITEM!"==".env" set "SKIP=1"
            if "!SKIP!"=="0" if exist "%FCC_DIR%\!ITEM!" del /f /q "%FCC_DIR%\!ITEM!" >nul 2>&1
        )
    )
    if exist "%BACKUP_DIR%" (
        for /d %%D in ("%BACKUP_DIR%\*") do (
            move /Y "%%D" "%FCC_DIR%\%%~nxD" >nul 2>&1
        )
        for %%F in ("%BACKUP_DIR%\*") do (
            move /Y "%%F" "%FCC_DIR%\%%~nxF" >nul 2>&1
        )
        rmdir /s /q "%BACKUP_DIR%" 2>nul
    )
    rmdir /s /q "%STAGING%" 2>nul
    echo Rollback complete. Previous files restored.
    set "EXIT_CODE=1"
) else (
    rmdir /s /q "%BACKUP_DIR%" 2>nul
    rmdir /s /q "%STAGING%" 2>nul

    if exist "%FCC_DIR%\runtime\node.exe" set "NODE_EXE=%FCC_DIR%\runtime\node.exe"

    set "NEW_VER=?"
    for /f "usebackq delims=" %%V in (`"!NODE_EXE!" "%SCRIPT_DIR%\read-app-version.mjs" 2^>nul`) do set "NEW_VER=%%V"

    if "%OPT_QUIET%"=="0" (
        echo.
        echo Update complete: %CURRENT_VER% -^> !NEW_VER!
    )

    if "%OPT_NO_START%"=="1" (
        if "%OPT_QUIET%"=="0" echo Skipping service start ^(--no-start^).
    ) else (
        sc query "FactorioControlCenter" >nul 2>&1
        if errorlevel 1 (
            if "%OPT_RESTART_STANDALONE%"=="1" (
                if "%OPT_QUIET%"=="0" echo Starting standalone panel process...
                start "Factorio Control Center" /D "%FCC_DIR%" "!NODE_EXE!" "%FCC_DIR%\dist\main.js"
            ) else (
                if "%OPT_QUIET%"=="0" echo You can start the panel with Start.bat -^> 1. Start panel.
            )
        ) else (
            if exist "%FCC_DIR%\runtime\node.exe" if exist "%SCRIPT_DIR%\nssm\nssm.exe" (
                "%SCRIPT_DIR%\nssm\nssm.exe" set "FactorioControlCenter" Application "%FCC_DIR%\runtime\node.exe" >nul 2>&1
            )
            if "%OPT_QUIET%"=="0" echo Starting Windows service...
            if "%OPT_QUIET%"=="1" (
                call "%SCRIPT_DIR%\install-service.bat" start --quiet
            ) else (
                call "%SCRIPT_DIR%\install-service.bat" start
            )
            if errorlevel 1 (
                echo ERROR: Service start failed. Try Start.bat -^> 5. Start service or 1. Start panel.
            )
        )
    )
)
)
REM Return outside the parenthesized block; cmd.exe swallows exit /b inside (...) after call.
exit /b !EXIT_CODE!
